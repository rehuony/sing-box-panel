// SPDX-License-Identifier: GPL-3.0-or-later

// Package agent connects a node to its panel: enrollment, the authenticated
// session and reconnection. The node dials out; it accepts no connection from
// its panel.
package agent

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"

	"github.com/rehuony/sing-box-panel/internal/buildinfo"
	"github.com/rehuony/sing-box-panel/internal/geo"
	"github.com/rehuony/sing-box-panel/internal/nodeapi"
	"github.com/rehuony/sing-box-panel/internal/procctl"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/host"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/service"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/settings"
	"github.com/rehuony/sing-box-panel/internal/sing-box-node/store"
	"github.com/rehuony/sing-box-panel/internal/systemd"
)

const (
	// enrollmentCheckInterval is how often a running node looks for an
	// enrollment saved while it runs.
	enrollmentCheckInterval = 3 * time.Second
	// handshakeTimeout bounds each handshake step of a session or release
	// fetch; transferIdleTimeout bounds the wait for each chunk of a
	// download.
	handshakeTimeout    = 15 * time.Second
	transferIdleTimeout = time.Minute
	enrollTimeout       = 30 * time.Second
	minimumBackoff      = time.Second
	maximumBackoff      = time.Minute
	// maximumCommands bounds the commands a node runs at once; more wait
	// for a slot until their deadline.
	maximumCommands = 8
)

// Options supplies the agent's collaborators.
type Options struct {
	// Log reports session changes and the node's events at a level such as
	// info, warn or error; nil discards them.
	Log func(level, message string)
	// Connected, if set, is called after each authenticated Welcome.
	Connected func()
	// Geo locates the node's public address from local databases. The caller closes it after Run.
	Geo *geo.Service
	// Console, if set, serves the local console beside the node's sessions
	// until its context ends; its error stops the node. Through the console
	// an unenrolled node can be enrolled, and readings shows the node's own
	// state.
	Console func(ctx context.Context, readings ReadingsSource) error
	// Update adjusts how the node updates itself when the panel asks.
	Update UpdateOptions
	// Control, if set, opens local control of the running node for server
	// stop and server status; Run fills in its data directory.
	Control *procctl.Status
	// Ready, if set, is called once the runtime is reconciled and the
	// console is serving.
	Ready func()
}

func (options Options) logf(level, format string, args ...any) {
	if options.Log != nil {
		options.Log(level, fmt.Sprintf(format, args...))
	}
}

// EnrollmentError is a code exchange with a panel that did not complete.
type EnrollmentError struct {
	// URL is the panel's base URL the code names.
	URL string
	// Rejected reports that the panel refused the code; otherwise the panel
	// could not be reached or could not enroll the node.
	Rejected bool
	Reason   string
}

func (err *EnrollmentError) Error() string {
	return fmt.Sprintf("enroll with %s: %s", err.URL, err.Reason)
}

// Enroll exchanges an enrollment code for a node identity with a new key and
// saves it in dataDir, replacing any previous enrollment.
func Enroll(ctx context.Context, dataDir, rawCode string, build buildinfo.Info) (settings.Enrollment, error) {
	code, err := nodeapi.ParseEnrollmentCode(rawCode)
	if err != nil {
		return settings.Enrollment{}, err
	}
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return settings.Enrollment{}, err
	}
	client, err := panelClient(code.URL)
	if err != nil {
		return settings.Enrollment{}, err
	}
	defer client.Close()
	hostname, _ := os.Hostname()
	ctx, cancel := context.WithTimeout(ctx, enrollTimeout)
	defer cancel()
	response, err := client.Enroll(ctx, &nodeapi.EnrollRequest{
		Token: code.Token, PublicKey: publicKey, Protocol: protocol(), BuildVersion: build.Version,
		Platform: platform(), Hostname: hostname,
	})
	if err != nil {
		var refused *nodeapi.Error
		if errors.As(err, &refused) {
			switch refused.Code {
			case nodeapi.CodeInvalidArgument, nodeapi.CodeUnauthenticated, nodeapi.CodePermissionDenied, nodeapi.CodeFailedPrecondition:
				return settings.Enrollment{}, &EnrollmentError{URL: code.URL, Rejected: true, Reason: refused.Message}
			}
		}
		return settings.Enrollment{}, &EnrollmentError{URL: code.URL, Reason: describe(err)}
	}
	enrollment := settings.Enrollment{
		URL: code.URL, PanelID: response.GetPanelId(), NodeID: response.GetNodeId(), Key: privateKey,
	}
	if err := settings.SaveEnrollment(dataDir, enrollment); err != nil {
		return settings.Enrollment{}, fmt.Errorf("the panel enrolled node %s but saving the enrollment failed; issue a new code: %w", enrollment.NodeID, err)
	}
	return enrollment, nil
}

// Run starts the node: it opens the node database, starts and recovers the
// runtime, and holds a session with the panel the link is enrolled with until
// ctx ends, reconnecting with backoff and starting over whenever the
// enrollment changes. An unenrolled node waits for the console to enroll it.
func Run(ctx context.Context, link *Link, options Options) (runErr error) {
	if !link.Enrolled() && options.Console == nil {
		return settings.ErrNotEnrolled
	}
	dataDir := link.dataDir
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return fmt.Errorf("create the node data directory: %w", err)
	}
	lease, err := procctl.AcquireLease(dataDir)
	if errors.Is(err, procctl.ErrLeaseHeld) {
		return fmt.Errorf("a node already runs with the data directory %s; see sing-box-node server status", dataDir)
	}
	if err != nil {
		return err
	}
	var control *procctl.Control
	if options.Control != nil {
		// Stop requests cancel ctx; stop is acknowledged only after every
		// resource below is closed and the lease is released.
		var cancel context.CancelFunc
		ctx, cancel = context.WithCancel(ctx)
		defer cancel()
		status := *options.Control
		status.DataDir = dataDir
		if control, err = procctl.Listen(status, cancel); err != nil {
			return errors.Join(err, lease.Close())
		}
		stopMarking := context.AfterFunc(ctx, control.Stopping)
		defer stopMarking()
	}
	defer func() {
		if control != nil {
			control.StopAccepting()
		}
		runErr = errors.Join(runErr, lease.Close())
		if control != nil {
			control.Finish(runErr)
		}
	}()
	database, err := store.Open(ctx, filepath.Join(dataDir, "node.db"))
	if err != nil {
		return fmt.Errorf("open node database: %w", err)
	}
	defer func() { runErr = errors.Join(runErr, database.Close()) }()
	node, err := service.New(database, service.Options{DataDir: dataDir, Panel: link, Events: func(event service.Event) {
		if len(event.Metadata) == 0 {
			options.logf(event.Level, "%s", event.Message)
			return
		}
		options.logf(event.Level, "%s %v", event.Message, event.Metadata)
	}})
	if err != nil {
		return err
	}
	runtime, err := node.Start(ctx)
	if err != nil {
		if ctx.Err() != nil {
			return nil
		}
		return err
	}
	defer func() { runErr = errors.Join(runErr, runtime.Close()) }()
	runtime.StartRecovery(ctx)
	instanceID, err := database.InstanceID(ctx)
	if err != nil {
		return err
	}
	// Background work stops when Run returns, for any reason; a console that
	// fails stops the node.
	ctx, stop := context.WithCancelCause(ctx)
	var background sync.WaitGroup
	defer func() { stop(nil); background.Wait() }()
	background.Go(func() { node.RunPublicIPDetection(ctx) })
	if options.Geo != nil {
		background.Go(func() {
			options.Geo.Run(ctx, func(err error) { options.logf("warn", "Geolocation database download failed: %v", err) })
		})
	}
	background.Go(func() { node.RunTrafficCollection(ctx) })
	// An enrollment saved by sing-box-node enroll while the node runs
	// replaces the current one, as the console's does.
	background.Go(func() { link.watch(ctx, enrollmentCheckInterval, options.logf) })
	self := newUpdates(dataDir, link.build, options.Update)
	self.load()
	// A system service that staged an update stops for its unit to install
	// it: Run then returns systemd.ErrRestart.
	self.exit = func() { stop(systemd.ErrRestart) }
	// The sessions' reports and the console share one host sampler.
	sampler := &host.Sampler{}
	if options.Console != nil {
		background.Go(func() {
			if err := options.Console(ctx, readingsOf(node, sampler, dataDir)); err != nil {
				stop(fmt.Errorf("console: %w", err))
			}
		})
	}
	if control != nil {
		control.Ready(options.Control.Listen)
	}
	if options.Ready != nil {
		options.Ready()
	}

	slots := make(chan struct{}, maximumCommands)
	var inFlight sync.WaitGroup
	defer inFlight.Wait()
	link.supervise(ctx, func(attempt context.Context, enrollment settings.Enrollment, connected func()) error {
		client, err := panelClient(enrollment.URL)
		if err != nil {
			return err
		}
		defer client.Close()
		commands := &executor{
			node: node, owner: networkOwner(enrollment), database: database, fetch: fetchArtifact(client), now: time.Now, slots: slots, updates: self,
			fetchRelease: func(ctx context.Context, version, dir string) error {
				_, err := fetchRelease(ctx, client, enrollment, link.build, version, dir)
				return err
			},
		}
		identity := sessionIdentity{enrollment: enrollment, instanceID: instanceID, build: link.build}
		return holdSession(attempt, ctx, client, identity, commands, sampler, options.Geo, dataDir, &inFlight, func() {
			options.logf("info", "Connected to panel %s as node %s", enrollment.URL, enrollment.NodeID)
			connected()
			if options.Connected != nil {
				options.Connected()
			}
		})
	}, options.logf)
	// Only a failed console ends the node with an error.
	if cause := context.Cause(ctx); !errors.Is(cause, context.Canceled) && !errors.Is(cause, context.DeadlineExceeded) {
		return cause
	}
	return nil
}

// sessionIdentity is who the node is to its panel.
type sessionIdentity struct {
	enrollment settings.Enrollment
	instanceID string
	build      buildinfo.Info
}

// holdSession authenticates one session, reports the node's state and serves
// its commands until it or attempt ends, and calls connected once it serves
// commands. Commands run on lifetime, not on the session: a command in flight
// finishes even when the session drops, and the panel learns its outcome from
// the node's state.
func holdSession(attempt, lifetime context.Context, client *nodeapi.Client, identity sessionIdentity, commands *executor,
	sampler *host.Sampler, locator *geo.Service, dataDir string, inFlight *sync.WaitGroup, connected func(),
) error {
	ctx, cancel := context.WithCancel(attempt)
	defer cancel()
	stream, err := client.Connect(ctx)
	if err != nil {
		return err
	}
	// A panel that stops answering ends the session, whatever proxies stand
	// between them.
	stream.KeepAlive()
	welcome, err := authenticate(stream, identity, false)
	if err != nil {
		return err
	}
	commands.applyCoreLogPolicy(ctx, welcome.GetCoreLogPolicy())
	var sendMu sync.Mutex
	send := func(frame *nodeapi.ConnectRequest) error {
		sendMu.Lock()
		defer sendMu.Unlock()
		return stream.Send(frame)
	}
	// The panel accepts commands once it has the node's state.
	reports := newReporter(commands.node, commands.database, sampler, dataDir, send, welcome.GetRuntimeHistoryAfter())
	if locator != nil {
		reports.locate = locator.Locate
	}
	reports.updates = commands.updates
	if err := reports.start(ctx); err != nil {
		return fmt.Errorf("report state: %w", err)
	}
	connected()
	reporting := make(chan error, 1)
	go func() { reporting <- reports.run(ctx, welcome.GetMetricsInterval().AsDuration()) }()
	defer func() { cancel(); <-reporting }()
	frames := make(chan *nodeapi.ConnectResponse)
	received := make(chan error, 1)
	go func() {
		for {
			frame, err := stream.Recv()
			if err != nil {
				received <- err
				return
			}
			select {
			case frames <- frame:
			case <-ctx.Done():
				return
			}
		}
	}()
	var runningMu sync.Mutex
	running := map[string]context.CancelFunc{}
	for {
		var frame *nodeapi.ConnectResponse
		select {
		case err := <-received:
			return err
		case err := <-reporting:
			reporting <- err
			if err == nil {
				err = ctx.Err()
			}
			return fmt.Errorf("report state: %w", err)
		case frame = <-frames:
		}
		switch {
		case frame.GetTelemetryControl() != nil:
			reports.setInterval(frame.GetTelemetryControl().GetMetricsInterval().AsDuration())
		case frame.GetCoreLogPolicy() != nil:
			commands.applyCoreLogPolicy(ctx, frame.GetCoreLogPolicy())
		case frame.GetCommand() != nil:
			command := frame.GetCommand()
			commandContext, stop := context.WithCancel(lifetime)
			runningMu.Lock()
			running[command.GetRequestId()] = stop
			runningMu.Unlock()
			inFlight.Add(1)
			go func() {
				defer inFlight.Done()
				defer func() {
					runningMu.Lock()
					delete(running, command.GetRequestId())
					runningMu.Unlock()
					stop()
				}()
				result := commands.execute(commandContext, command)
				if nodeapi.ChangesState(command.GetBody()) {
					// The panel sees the state a command left before its result.
					_ = reports.reportChange(ctx, command.GetRequestId())
				}
				_ = send(&nodeapi.ConnectRequest{Frame: &nodeapi.ConnectRequest_Result{Result: result}})
				if followUp := commands.takeFollowUp(command.GetRequestId()); followUp != nil {
					followUp()
				}
			}()
		case frame.GetCancel() != nil:
			runningMu.Lock()
			if stop := running[frame.GetCancel().GetRequestId()]; stop != nil {
				stop()
			}
			runningMu.Unlock()
		}
	}
}

// fetchArtifact streams a cached core artifact the panel granted.
func fetchArtifact(client *nodeapi.Client) func(context.Context, string, string, io.Writer) (int64, error) {
	return func(ctx context.Context, grant, artifactID string, destination io.Writer) (int64, error) {
		stream, err := client.FetchArtifact(ctx, &nodeapi.FetchArtifactRequest{Grant: grant, ArtifactId: artifactID})
		if err != nil {
			return 0, err
		}
		defer stream.Close(nil)
		var total int64
		for {
			chunk, err := stream.RecvWithin(transferIdleTimeout)
			if errors.Is(err, io.EOF) {
				return total, nil
			}
			if err != nil {
				return total, err
			}
			written, err := destination.Write(chunk.GetData())
			total += int64(written)
			if err != nil {
				return total, err
			}
		}
	}
}

func protocol() *nodeapi.ProtocolVersion {
	return &nodeapi.ProtocolVersion{Major: nodeapi.ProtocolMajor, Minor: nodeapi.ProtocolMinor}
}

func platform() *nodeapi.Platform {
	return &nodeapi.Platform{Os: runtime.GOOS, Arch: runtime.GOARCH}
}

// describe renders why an exchange with the panel ended: the panel's own
// reason when it gave one.
func describe(err error) string {
	switch {
	case err == nil:
		return "closed"
	case errors.Is(err, io.EOF):
		return "the panel closed the connection"
	}
	return err.Error()
}

func authenticate(stream *nodeapi.ConnectClient, identity sessionIdentity, checkOnly bool) (*nodeapi.Welcome, error) {
	enrollment := identity.enrollment
	if err := stream.Send(&nodeapi.ConnectRequest{Frame: &nodeapi.ConnectRequest_Hello{Hello: &nodeapi.Hello{
		NodeId: enrollment.NodeID, Protocol: protocol(), BuildVersion: identity.build.Version, Platform: platform(),
		InstanceId: identity.instanceID, CheckOnly: checkOnly,
	}}}); err != nil {
		return nil, err
	}
	frame, err := stream.RecvWithin(handshakeTimeout)
	if err != nil {
		return nil, err
	}
	challenge := frame.GetChallenge()
	if challenge == nil {
		return nil, errors.New("the panel did not send a challenge")
	}
	if challenge.GetPanelId() != enrollment.PanelID {
		return nil, fmt.Errorf("the panel identifies as %q, not the enrolled panel %q", challenge.GetPanelId(), enrollment.PanelID)
	}
	if err := stream.Send(&nodeapi.ConnectRequest{Frame: &nodeapi.ConnectRequest_Proof{
		Proof: nodeapi.SignProof(enrollment.Key, enrollment.PanelID, enrollment.NodeID, challenge.GetNonce()),
	}}); err != nil {
		return nil, err
	}
	frame, err = stream.RecvWithin(handshakeTimeout)
	if err != nil {
		return nil, err
	}
	welcome := frame.GetWelcome()
	if welcome == nil {
		return nil, errors.New("the panel did not welcome the session")
	}
	return welcome, nil
}
