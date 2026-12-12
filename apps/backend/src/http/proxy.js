/**
 * Node 自带的 fetch 不读代理环境变量。设置了 HTTPS_PROXY / HTTP_PROXY 时（例如本机经代理访问 Google），
 * 出站请求（OAuth 令牌交换等）改走代理；支持 http:// 与 socks5://。VPS 上不设置即直连。
 * 内置 fetch 与 undici 包的版本不同，混用会出错（UND_ERR_INVALID_ARG），所以一并换成 undici 的实现。
 * 只在需要代理时才加载 undici：导入它就会注册全局 dispatcher，内置 fetch 随之改用它，
 * 带 Content-Length 头的请求（如 arctic 的 Google 令牌交换）会因此失败。
 *
 * 返回使用的代理地址；没有设置时返回空字符串。
 */
export async function useProxyFromEnv(env = process.env, log = console.log) {
  const proxy = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || '';
  if (!proxy) return '';
  const undici = await import('undici');
  const { fetch, Request, Response, Headers, FormData } = undici;
  Object.assign(globalThis, { fetch, Request, Response, Headers, FormData });
  const socks = /^socks5h?:\/\//i.test(proxy);
  undici.setGlobalDispatcher(socks ? new undici.Socks5ProxyAgent(proxy) : new undici.EnvHttpProxyAgent());
  log(`出站请求经${socks ? ' SOCKS5' : ' HTTP'} 代理 ${new URL(proxy).host}`);
  return proxy;
}
