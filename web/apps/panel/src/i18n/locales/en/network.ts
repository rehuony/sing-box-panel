export const network = {
  restart: {
    title_one: '{{count}} node runs an older configuration',
    title_other: '{{count}} nodes run an older configuration',
    action: 'Restart',
  },
  inbound: {
    title: 'Node network',
    port: 'Network port',
    portHelp: 'Entries that send traffic out of this node connect to it on this port.',
    serverName: 'Handshake site',
    serverNameHelp: 'The site whose TLS handshake the node shows anyone else who connects to the network port.',
    saved: 'Node network saved',
    invalid: {
      port: 'The port is a number from 1 to 65535',
      serverName: 'The handshake site is a domain name',
    },
  },
} as const;
