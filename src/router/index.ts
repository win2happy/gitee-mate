import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router'
import { useAccountStore } from '@/stores/account'
import { useSettingsStore } from '@/stores/settings'

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'dashboard',
    component: () => import('@/views/DashboardView.vue'),
    meta: { titleKey: 'nav.dashboard' },
  },
  {
    path: '/repos',
    name: 'repos',
    component: () => import('@/views/ReposView.vue'),
    meta: { titleKey: 'nav.repos', requiresAccount: true },
  },
  {
    path: '/repos/:owner/:repo',
    name: 'repo-detail',
    component: () => import('@/views/RepoDetailView.vue'),
    meta: { titleKey: 'repo.detail', requiresAccount: true },
  },
  {
    path: '/search',
    name: 'search',
    component: () => import('@/views/SearchView.vue'),
    meta: { titleKey: 'nav.search' },
  },
  {
    path: '/favorites',
    name: 'favorites',
    component: () => import('@/views/FavoritesView.vue'),
    meta: { titleKey: 'nav.favorites', requiresAccount: true },
  },
  {
    path: '/issues',
    name: 'issues',
    component: () => import('@/views/GlobalIssuesView.vue'),
    meta: { titleKey: 'nav.issues', requiresAccount: true },
  },
  {
    path: '/pulls',
    name: 'pulls',
    component: () => import('@/views/GlobalPullsView.vue'),
    meta: { titleKey: 'nav.pulls', requiresAccount: true },
  },
  {
    path: '/releases',
    name: 'releases',
    component: () => import('@/views/GlobalReleasesView.vue'),
    meta: { titleKey: 'nav.releases', requiresAccount: true },
  },
  {
    path: '/notifications',
    name: 'notifications',
    component: () => import('@/views/NotificationsView.vue'),
    meta: { titleKey: 'nav.notifications', requiresAccount: true },
  },
  {
    path: '/local-repos',
    name: 'local-repos',
    component: () => import('@/views/LocalReposView.vue'),
    meta: { titleKey: 'nav.localRepos' },
  },
  {
    path: '/accounts',
    name: 'accounts',
    component: () => import('@/views/AccountsView.vue'),
    meta: { titleKey: 'nav.accounts' },
  },
  {
    path: '/settings',
    name: 'settings',
    component: () => import('@/views/SettingsView.vue'),
    meta: { titleKey: 'nav.settings' },
  },
  {
    path: '/logs',
    name: 'logs',
    component: () => import('@/views/LogsView.vue'),
    meta: { titleKey: 'nav.logs' },
  },
  {
    path: '/help',
    name: 'help',
    component: () => import('@/views/HelpView.vue'),
    meta: { titleKey: 'nav.help' },
  },
  {
    path: '/oauth/callback',
    name: 'oauth-callback',
    component: () => import('@/views/OAuthCallbackView.vue'),
    meta: { titleKey: 'account.oauthCallbackTitle' },
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/',
  },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
  scrollBehavior() {
    return { top: 0 }
  },
})

router.beforeEach((to) => {
  try {
    const accountStore = useAccountStore()
    const settingsStore = useSettingsStore()
    if (settingsStore.settings.lock.enabled && settingsStore.locked) {
      return false
    }
    if (to.meta.requiresAccount && accountStore.accounts.length === 0) {
      return { name: 'accounts', query: { onboarding: '1' } }
    }
  } catch {
    // store 尚未就绪时放行
  }
  return true
})

export default router
