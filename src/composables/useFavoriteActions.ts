import { useI18n } from 'vue-i18n'
import { ElMessageBox } from 'element-plus'
import type { Repo } from '@/shared/types'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useUiStore } from '@/stores/ui'

/** 收藏/取消收藏仓库，收藏时允许设置分组 */
export function useFavoriteActions() {
  const { t } = useI18n()
  const accountStore = useAccountStore()
  const library = useLibraryStore()
  const ui = useUiStore()

  async function toggleFavorite(repo: Repo) {
    const accountId = accountStore.currentAccountId
    if (!accountId) {
      ui.warn(t('notify.noAccount'))
      return
    }
    const existing = library.getFavorite(accountId, repo.fullName)
    if (existing) {
      await library.toggleFavorite(repo, accountId)
      ui.success(t('repo.unfavoriteSuccess'))
      return
    }
    let group = ''
    try {
      const result = await ElMessageBox.prompt(t('repo.favoriteGroupPrompt'), t('repo.favorite'), {
        confirmButtonText: t('common.confirm'),
        cancelButtonText: t('common.cancel'),
        inputValue: '',
        inputPlaceholder: t('repo.favoriteGroupPlaceholder'),
      })
      group = (result.value || '').trim()
    } catch {
      return
    }
    await library.toggleFavorite(repo, accountId, group)
    ui.success(t('repo.favoriteSuccess'))
  }

  return { toggleFavorite }
}
