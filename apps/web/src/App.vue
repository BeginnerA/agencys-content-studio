<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getSocket } from './lib/socket'
import Icon from './components/common/Icon.vue'
import ConfirmHost from './components/common/ConfirmHost.vue'
import CommandPalette from './components/common/CommandPalette.vue'
import { pending, refreshPending, startPendingWatcher } from './lib/pending'
import { initNotify } from './lib/notify'
import { bindHotkey, initHotkeys } from './lib/hotkeys'
import { installHoverTip } from './lib/hover-tip'
import { NAVS, type NavItem } from './lib/nav'
// 版本真源：仓库根 package.json 的 version（与发布 tag 同步递增），界面各处只读该值，不再各自写死
import { version as appVersion } from '../../../package.json'

const route = useRoute()
const router = useRouter()

// 菜单模式：轻松创作页用精简导航（含直达「设置」），专业工作台页用完整导航。
// 模式随导航「粘滞」——从精简模式点击「设置」进入 /system 时保持精简导航，
// 不会强制展开为专业工作台菜单（降低新手认知负担）。
function isWorkspaceRoute(path: string): boolean {
  return path === '/create' || path.startsWith('/create/')
}
// 初始：落在 /create 或 /system 用精简导航，其余专业路由用完整导航
const proMode = ref(!isWorkspaceRoute(route.path) && route.path !== '/system')
const WORKSPACE_NAVS: NavItem[] = [
  { to: '/create', icon: 'chat', label: '轻松创作' },
  { to: '/', icon: 'folder', label: '专业工作台' },
  { to: '/system', icon: 'cog', label: '设置' },
]
const shownNavs = computed(() => (proMode.value ? NAVS : WORKSPACE_NAVS))

// 画布工作台走沉浸式全屏：隐藏全局侧栏与主区内边距，由画布顶栏承担项目与资产库入口
const immersive = computed(
  () =>
    /^\/projects\/\d+\/library$/.test(route.path) &&
    route.query['view'] === 'canvas',
)

// 导航切换时联动菜单模式：/create* 归为精简；专业路由归为完整；/system（设置）保持当前模式不切换
watch(
  () => route.path,
  (path) => {
    if (isWorkspaceRoute(path)) proMode.value = false
    else if (path === '/system') return
    else proMode.value = true
  },
)
let stopPendingWatcher: (() => void) | null = null

// 全局命令面板（Ctrl/Cmd+K 经 lib/hotkeys 单例注册；批 2 已迁移统一键盘流）
const paletteOpen = ref(false)
let unbindPaletteKey: (() => void) | null = null

// 侧栏折叠：偏好持久化到 localStorage（不可用时静默降级为展开）
const SIDE_KEY = 'agencys.side.collapsed'
const collapsed = ref(false)
try {
  collapsed.value = localStorage.getItem(SIDE_KEY) === '1'
} catch {
  /* 隐私模式等场景忽略 */
}

function toggleSide() {
  collapsed.value = !collapsed.value
  try {
    localStorage.setItem(SIDE_KEY, collapsed.value ? '1' : '0')
  } catch {
    /* 持久化失败不影响折叠 */
  }
}

// 主导航（定义于 lib/nav.ts，与命令面板共享；「项目」含全局待审阅角标）

onMounted(() => {
  // 全局单连接：先连接便于页面级 join room（重复 connect 由 io 单例避免）
  const s = getSocket()
  if (!s.connected) s.connect()
  // 全局待审阅角标：首拉 + 30s 轮询 + 可见性恢复
  stopPendingWatcher = startPendingWatcher()
  // 浏览器通知（run 终态 / 闸门 / 批次收敛；不可用静默降级）
  initNotify(router)
  // 全局快捷键：唯一文档级监听 + Ctrl/Cmd+K 切换命令面板
  initHotkeys()
  // 全站悬浮提示：压掉原生 title 气泡，改画与暗色台面同源的浮层
  installHoverTip()
  unbindPaletteKey = bindHotkey({ key: 'k', ctrlOrMeta: true }, () => {
    paletteOpen.value = !paletteOpen.value
  })
})

// 路由切换时刷新待审阅角标（导航后数据可能已过期；并发合并避免重复请求）
watch(
  () => route.fullPath,
  () => void refreshPending(),
)

onBeforeUnmount(() => {
  // 不主动断开：单页内多个视图共享连接
  stopPendingWatcher?.()
  unbindPaletteKey?.()
})
</script>

<template>
  <div class="layout" :class="{ immersive }">
    <aside class="side" :class="{ collapsed }">
      <div class="logo">
        <span class="mark" aria-label="百工工作室">
          <!-- 品牌 mark「榫卯拼块」：紫→靛台面 + 深色卯槽 + 悬停翠绿公件 -->
          <svg viewBox="0 0 84 84" aria-hidden="true">
            <defs>
              <linearGradient id="mkbg" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stop-color="#8b5cf6" />
                <stop offset=".62" stop-color="#6366f1" />
                <stop offset="1" stop-color="#4f46e5" />
              </linearGradient>
              <linearGradient id="mkg" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color="#4ade80" />
                <stop offset="1" stop-color="#22c55e" />
              </linearGradient>
            </defs>
            <rect width="84" height="84" rx="19" fill="url(#mkbg)" />
            <rect
              x="22"
              y="33"
              width="13"
              height="24"
              rx="3.5"
              fill="#0d1730"
            />
            <rect x="22" y="33" width="6.5" height="24" rx="3" fill="#16224a" />
            <rect
              x="41.5"
              y="28.5"
              width="25"
              height="33"
              rx="8.5"
              fill="url(#mkg)"
            />
            <rect
              x="34.5"
              y="38"
              width="7"
              height="14"
              rx="2.4"
              fill="url(#mkg)"
            />
          </svg>
        </span>
        <span class="lt">
          百工工作室
          <small>模板化流水线工作台</small>
        </span>
      </div>
      <button
        class="search-btn"
        type="button"
        aria-label="搜索（Ctrl K）"
        :title="collapsed ? '搜索（Ctrl K）' : undefined"
        @click="paletteOpen = true"
      >
        <Icon name="search" :size="15" />
        <span class="lb">搜索</span>
        <kbd>Ctrl K</kbd>
      </button>
      <nav id="side-nav" class="navs">
        <RouterLink
          v-for="n in shownNavs"
          :key="n.to"
          class="nav"
          :to="n.to"
          :title="collapsed ? n.label : undefined"
        >
          <Icon :name="n.icon" :size="16" />
          <span class="lb">{{ n.label }}</span>
          <span
            v-if="n.to === '/' && pending.total > 0"
            class="nbadge"
            :title="`${pending.total} 项待审阅`"
            :aria-label="`${pending.total} 项待审阅`"
            >{{ pending.total }}</span
          >
        </RouterLink>
      </nav>
      <button
        class="collapse"
        type="button"
        :aria-expanded="!collapsed"
        aria-controls="side-nav"
        :aria-label="collapsed ? '展开侧栏菜单' : '折叠侧栏菜单'"
        :title="collapsed ? '展开侧栏菜单' : '折叠侧栏菜单'"
        @click="toggleSide"
      >
        <Icon :name="collapsed ? 'chevron-right' : 'chevron-left'" :size="16" />
      </button>
      <div class="foot">
        数据与成片都存在这台电脑<br />
        调用云端模型、检查更新时才出网
        <span class="ver" title="当前安装版本，与发布版本号同源"
          >v{{ appVersion }}</span
        >
      </div>
    </aside>
    <main class="main">
      <!-- 复用键 = 路径：详情视图（run/batch/项目/会话）把 route.params.id 读成初值快照，
           同路由换 id 必须重建组件，否则停在旧实体（旧数据 + 旧 socket room）；
           只取 path 不取 fullPath，query 变化（画布切换 / 列表筛选）保留实例与编辑态 -->
      <RouterView :key="route.path" />
    </main>
    <!-- 全局命令式确认弹窗（confirmDialog()）宿主 -->
    <ConfirmHost />
    <!-- 全局命令面板（搜索直达；Ctrl/Cmd+K 或侧栏按钮打开） -->
    <CommandPalette v-if="paletteOpen" @close="paletteOpen = false" />
  </div>
</template>

<style scoped>
.layout.immersive .side {
  display: none;
}

.layout.immersive .main {
  padding: 0;
  overflow: hidden;
}

/* 侧栏页脚版本徽标：随页脚文字另起一行，字号与页脚一致，配色走主题变量 */
.foot .ver {
  display: block;
  width: fit-content;
  margin-top: 7px;
  padding: 1px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--text-2);
  background: var(--panel);
}
</style>
