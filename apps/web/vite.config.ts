import { defineConfig, loadEnv, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'

/**
 * 开发态兜底：`<style scoped src="./x.css">` 的样式请求若在 .vue 主模块被转换之前到达
 * （冷启动/热更新重排时可能发生），plugin-vue 的小节描述符缓存会落空，退化成空作用域 id
 * 把选择器编成 `[data-v-]`，整页样式失配且被 Vite 模块缓存固化到进程结束。
 * 这里在服务态下按 URL 上的 scoped 参数把落空的作用域 id 补回（构建产物不受影响）。
 */
function scopedSrcStyleFix(): Plugin {
  return {
    name: 'acs:scoped-src-style-fix',
    apply: 'serve',
    enforce: 'post',
    transform(code, id) {
      if (!id.includes('vue&type=style') || !/[?&]scoped=/.test(id) || !/[?&]src=/.test(id)) return null
      if (!code.includes('[data-v-]')) return null
      const m = /[?&]scoped=([0-9a-f]{8})(?:&|$)/.exec(id)
      if (!m) return null
      return { code: code.replaceAll('[data-v-]', `[data-v-${m[1]}]`), map: null }
    },
  }
}

export default defineConfig(({ mode }) => {
  // .env 位于仓库根（apps/web 的上两级），显式指定 envDir 让 loadEnv 读取到 CSTUDIO_PORT
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
  const env = loadEnv(mode, repoRoot, '');
  // 端口单一来源：.env / 进程环境的 CSTUDIO_PORT，回退 3001（与 server env.ts 默认值一致）
  const apiPort = env.CSTUDIO_PORT || process.env.CSTUDIO_PORT || '3001';
  const apiTarget = `http://127.0.0.1:${apiPort}`;
  // Web dev 端口：.env 的 CSTUDIO_WEB_PORT，回退 5273（避开 Vite 默认 5173/5174 递增冲突链）
  const webPort = Number(env.CSTUDIO_WEB_PORT || process.env.CSTUDIO_WEB_PORT || '5273');

  return {
    plugins: [vue(), scopedSrcStyleFix()],
    server: {
      // 独占端口：默认 5273（远离 Vite 5173/5174 常见冲突链），可用 CSTUDIO_WEB_PORT 覆盖；仅绑 IPv4 localhost
      host: '127.0.0.1',
      port: webPort,
      strictPort: true,
      proxy: {
        '/api': { target: apiTarget, changeOrigin: true },
        '/socket.io': { target: apiTarget, ws: true },
      },
    },
  };
});
