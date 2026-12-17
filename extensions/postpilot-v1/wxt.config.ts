import { defineConfig } from "wxt";

// Deterministic dev public key -> pinned unpacked ID: kendjggjoodbkaogcikpljmajoneilpa
// Set POSTPILOT_CWS_KEY when building v1.0 for Chrome Web Store item upgrade.
const DEV_V1_PUBLIC_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA4IDeXHNnPnRQfhegbyi/jE8KwQdAczGLAjRNFxo8pneln0wqsWPhzC/JB+0BtbsWpLwBz6mazLvujgPQOH6ljQxev/i/XDCve591EsoDSdMSb/Baq24Vx72tpEaPG8y5++xq21Hn+cCewO54GjGE1GOWUUZiFgWS0+6fFnrR/CrvXnOvBtNcaVCuBSVwp90CHaBXlTo7owRZ9qWq03SAbnIfVVdXhY05kivPwmofvp8SIfMwLE0O3h1ezolTp1uEyD7FOA0JqBxeCUpdrKwZ3qw+SQmXj8OcRDa/8hHP/I+FBaVUWuFdW8M+CDtLYxBJb/Ubqz4knWYo3F38nvb1GwIDAQAB";

export default defineConfig({
  srcDir: "src",
  outDir: "build",
  modules: ["@wxt-dev/module-react"],
  manifestVersion: 3,
  vite: () => ({
    css: {
      postcss: {
        plugins: [],
      },
    },
  }),
  manifest: {
    name: "__MSG_extName__",
    description: "__MSG_extDescription__",
    default_locale: "zh_CN",
    version: "1.0.0",
    key: process.env.POSTPILOT_CWS_KEY || DEV_V1_PUBLIC_KEY,
    icons: {
      16: "icon/16.png",
      32: "icon/32.png",
      48: "icon/48.png",
      128: "icon/128.png",
    },
    permissions: ["storage", "tabs", "scripting", "alarms"],
    optional_permissions: ["debugger"],
    host_permissions: [
      "http://127.0.0.1/*",
      "http://localhost/*",
      "https://studio.pulseagent.io/*",
      "https://creator.douyin.com/*",
      "https://creator.xiaohongshu.com/*",
      "https://channels.weixin.qq.com/*",
      "https://mp.weixin.qq.com/*",
      "https://member.bilibili.com/*",
      "https://cp.kuaishou.com/*",
      "https://www.zhihu.com/*",
      "https://zhuanlan.zhihu.com/*",
      "https://weibo.com/*",
      "https://card.weibo.com/*",
      "https://x.com/*",
      "https://studio.youtube.com/*",
      "https://www.linkedin.com/*",
      "https://www.reddit.com/*",
      "https://www.tiktok.com/*",
    ],
  },
});
