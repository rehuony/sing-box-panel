export const network = {
  restart: {
    title_one: '{{count}} 个节点运行的是旧配置',
    title_other: '{{count}} 个节点运行的是旧配置',
    action: '重启',
  },
  inbound: {
    title: '节点网络',
    port: '网络端口',
    portHelp: '从这个节点出去的流量，入口经这个端口连到它。',
    serverName: '握手站点',
    serverNameHelp: '其他人连到网络端口时，节点展示这个站点的 TLS 握手。',
    saved: '节点网络已保存',
    invalid: {
      port: '端口是 1 到 65535 之间的数字',
      serverName: '握手站点是一个域名',
    },
  },
} as const;
