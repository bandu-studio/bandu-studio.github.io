// 拦截规则里固定不变的部分。Worker、名单生成脚本和服务器规则生成脚本共用。

export const MESSAGE = "对方是邪恶的公司，禁止访问";
export const LINK = '<https://bandu.studio/license/>; rel="blocked-by"';

// 浏览器标识里带这几个完整字样的拦，不分大小写。不用「Claude」模糊匹配。
// 不含 Claude-User 和 Claude-Code：用户在自己电脑上用 Claude Code 读网页时带的就是这两个词，
// 来源是用户自己的地址。抵制的是这家公司，不是用它模型的人。
// 这家公司的机器带这两个词来，照样被地址和网络编号拦住。
export const AGENTS = ["ClaudeBot", "Claude-SearchBot", "Claude-Agent", "Claude-Web", "anthropic-ai"];
export const AGENT_RE = new RegExp(AGENTS.join("|"), "i");

// 登记在 Anthropic, PBC 名下、按网络编号拦的四个。
// 60808 也登记给了 Anthropic，故意不拦：它现在宣告的 209.249.57.0/24 属于 Mitel Networks，拦了会误伤。
export const ASNS = [399358, 400243, 401551, 4167];

// 官方页面写明已停用的地址。它们可能已归别人，任何来源里出现都丢掉。
export const PHASED_OUT = ["34.162.46.92", "34.162.102.82", "34.162.136.91", "34.162.142.92", "34.162.183.95"];
