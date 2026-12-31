'use client'

import { appConfirm } from '@/components/AppDialogProvider'

import { useEffect, useState, useCallback } from 'react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogClose } from '@/components/ui/dialog'
import { UserPlus, Edit, Trash2, Search, RefreshCw, AlertCircle, Eye, EyeOff, Copy, Check, KeyRound, Fingerprint, Plus } from 'lucide-react'
import { formatDate } from '@/lib/utils'
import { apiDelete, apiFetch, apiPost, apiPatch } from '@/lib/api-client'
import { PasswordRequirements } from '@/components/PasswordRequirements'
import { passwordRuleHint, validateAccountPassword } from '@/lib/password-policy'
import { startRegistration } from '@simplewebauthn/browser'
import type { PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/browser'
import { getDisplayEmail } from '@/lib/user-contact'
import PlatformCopyValue from '@/components/PlatformCopyValue'
import { copyTextToClipboard } from '@/lib/clipboard'
import { getAccessToken } from '@/lib/token-store'

interface UserData {
  id: string
  email: string
  phone: string | null
  username: string | null
  name: string | null
  role: string
  isPlatformAdmin: boolean
  projectAccessScope: 'ALL_PROJECTS' | 'ASSIGNED_ONLY'
  projectMemberships: Array<{ project: { id: string; title: string; projectCode: string } }>
  createdAt: string
  updatedAt: string
}

interface ProjectOption {
  id: string
  title: string
  projectCode: string
}

// Shared initial/reset value handed straight to state: never mutate projectIds in place.
const EMPTY_NEW_USER = {
  email: '',
  phone: '',
  username: '',
  name: '',
  password: '',
  confirmPassword: '',
  role: 'MEMBER',
  isPlatformAdmin: false,
  projectAccessScope: 'ALL_PROJECTS',
  projectIds: [] as string[],
}

export default function UsersPage() {
  const t = useTranslations('users')
  const tc = useTranslations('common')
  const [users, setUsers] = useState<UserData[]>([])
  const [loading, setLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [loggedInUser, setLoggedInUser] = useState<UserData | null>(null)
  const [projects, setProjects] = useState<ProjectOption[]>([])

  // Modal states
  const [showAddUserModal, setShowAddUserModal] = useState(false)
  const [showEditUserModal, setShowEditUserModal] = useState(false)
  const [showPasswordModal, setShowPasswordModal] = useState(false)
  const [showPasskeyModal, setShowPasskeyModal] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)

  // Form states
  const [editingUser, setEditingUser] = useState<UserData | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<UserData | null>(null)

  // New user form
  const [newUserData, setNewUserData] = useState(EMPTY_NEW_USER)

  // Edit user form
  const [editFormData, setEditFormData] = useState({
    email: '',
    phone: '',
    username: '',
    name: '',
    role: 'MEMBER',
    isPlatformAdmin: false,
    projectAccessScope: 'ALL_PROJECTS',
    projectIds: [] as string[],
  })
  // 列表里别人的号只给掩码，展开要走带审计的接口。
  const [revealingPhone, setRevealingPhone] = useState(false)

  // Password form
  const [passwordData, setPasswordData] = useState({
    oldPassword: '',
    password: '',
    confirmPassword: '',
  })
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [copiedPassword, setCopiedPassword] = useState(false)

  // Passkey state
  const [passkeys, setPasskeys] = useState<any[]>([])
  const [passkeyAvailable, setPasskeyAvailable] = useState(false)

  // Action states
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  // 列表读取失败单独记：写进 `error` 的话只会浮在某一枚弹窗里，列表这边照旧画成「没有找到成员」。
  const [listError, setListError] = useState('')

  const fetchUsers = useCallback(async () => {
    try {
      const res = await apiFetch('/api/users')
      if (!res.ok) throw new Error('Failed to fetch users')
      const data = await res.json()
      setUsers(data.users)
      setListError('')
    } catch {
      setListError(t('failedToLoadUsers'))
    } finally {
      setLoading(false)
    }
  }, [t])

  const fetchLoggedInUser = useCallback(async () => {
    try {
      const res = await apiFetch('/api/platform/auth/session')
      if (res.ok) {
        const data = await res.json()
        setLoggedInUser(data.user)
      }
    } catch (err) {
      // Silently fail
    }
  }, [])

  const fetchPasskeyStatus = useCallback(async () => {
    try {
      const res = await apiFetch('/api/auth/passkey/status')
      if (res.ok) {
        const data = await res.json()
        setPasskeyAvailable(data.available)
      }
    } catch (err) {
      // Silently fail
    }
  }, [])

  const fetchPasskeys = useCallback(async (userId: string) => {
    try {
      const res = await apiFetch(`/api/auth/passkey/list?userId=${userId}`)
      if (res.ok) {
        const data = await res.json()
        setPasskeys(data.passkeys || [])
      }
    } catch (err) {
      // Silently fail
    }
  }, [])

  useEffect(() => {
    fetchUsers()
    fetchLoggedInUser()
    fetchPasskeyStatus()
    // Project assignment reads team-scoped data, so this call names the studio
    // credential itself instead of the platform token apiFetch would attach here.
    // With no studio session there is nothing to list, so skip rather than 401.
    const teamToken = getAccessToken()
    if (teamToken) {
      apiFetch('/api/projects', { headers: { Authorization: `Bearer ${teamToken}` } })
        .then((response) => response.ok ? response.json() : { projects: [] })
        .then((data) => setProjects((data.projects || []).map((project: ProjectOption) => ({ id: project.id, title: project.title, projectCode: project.projectCode }))))
        .catch(() => setProjects([]))
    }
  }, [fetchUsers, fetchLoggedInUser, fetchPasskeyStatus])

  // Filter users by search
  const filteredUsers = users.filter(user => {
    if (!searchQuery) return true
    const query = searchQuery.toLowerCase()
    return (
      getDisplayEmail(user.email).toLowerCase().includes(query) ||
      user.id.toLowerCase().includes(query) ||
      user.phone?.includes(query) ||
      user.name?.toLowerCase().includes(query) ||
      user.username?.toLowerCase().includes(query)
    )
  })

  // Password generation
  const generateRandomPassword = (forNewUser = false) => {
    const values = new Uint32Array(6)
    crypto.getRandomValues(values)
    const password = Array.from(values, value => String(value % 10)).join('')

    if (forNewUser) {
      setNewUserData(prev => ({ ...prev, password, confirmPassword: password }))
    } else {
      setPasswordData(prev => ({ ...prev, password, confirmPassword: password }))
    }
    setShowPassword(true)
    setShowConfirmPassword(true)
  }

  const copyPassword = async (password: string) => {
    if (await copyTextToClipboard(password)) {
      setCopiedPassword(true)
      setTimeout(() => setCopiedPassword(false), 2000)
    }
  }

  // Add user
  async function handleAddUser() {
    if ((!newUserData.email && !newUserData.phone) || !newUserData.password) {
      setError('邮箱或手机号至少填写一项，并设置密码')
      return
    }
    if (!validateAccountPassword(newUserData.password).isValid) {
      setError(passwordRuleHint)
      return
    }
    if (newUserData.username && newUserData.username.trim().length < 3) {
      setError('用户名至少需要 3 个字符')
      return
    }
    if (newUserData.password !== newUserData.confirmPassword) {
      setError(t('passwordsDoNotMatch'))
      return
    }

    setSaving(true)
    setError('')

    try {
      await apiPost('/api/users', {
        email: newUserData.email || undefined,
        phone: newUserData.phone || undefined,
        username: newUserData.username || undefined,
        name: newUserData.name || undefined,
        password: newUserData.password,
        role: newUserData.role,
        isPlatformAdmin: newUserData.isPlatformAdmin,
        projectAccessScope: newUserData.projectAccessScope,
        projectIds: newUserData.projectIds,
      })
      await fetchUsers()
      setNewUserData(EMPTY_NEW_USER)
      setShowAddUserModal(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToCreateUser'))
    } finally {
      setSaving(false)
    }
  }

  // Edit user
  function openEditModal(user: UserData) {
    setEditingUser(user)
    setEditFormData({
      email: getDisplayEmail(user.email),
      phone: user.phone || '',
      username: user.username || '',
      name: user.name || '',
      role: user.role,
      isPlatformAdmin: user.isPlatformAdmin,
      projectAccessScope: user.projectAccessScope,
      projectIds: user.projectMemberships.map((membership) => membership.project.id),
    })
    setError('')
    setShowEditUserModal(true)
  }

  async function revealEditPhone() {
    if (!editingUser) return
    setRevealingPhone(true)
    setError('')
    try {
      const data = await apiPost<{ phone: string | null }>(`/api/users/${editingUser.id}/reveal-phone`, {})
      setEditFormData(prev => ({ ...prev, phone: data.phone || '' }))
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法获取手机号')
    } finally {
      setRevealingPhone(false)
    }
  }

  async function handleEditUser() {
    if (!editingUser || (!editFormData.email && !editFormData.phone)) {
      setError('邮箱和手机号至少保留一项')
      return
    }

    setSaving(true)
    setError('')

    try {
      await apiPatch(`/api/users/${editingUser.id}`, {
        email: editFormData.email,
        // 掩码原样留着就是「这一栏没动」：提交它是写进一个假号码，提交空值等于解绑。
        ...(editFormData.phone.includes('*') ? {} : { phone: editFormData.phone || null }),
        username: editFormData.username || null,
        name: editFormData.name || null,
        role: editFormData.role,
        isPlatformAdmin: editFormData.isPlatformAdmin,
        projectAccessScope: editFormData.projectAccessScope,
        projectIds: editFormData.projectIds,
      })
      await fetchUsers()
      setShowEditUserModal(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToUpdateUser'))
    } finally {
      setSaving(false)
    }
  }

  // Change password
  function openPasswordModal(user: UserData) {
    setEditingUser(user)
    setPasswordData({ oldPassword: '', password: '', confirmPassword: '' })
    setShowPassword(false)
    setShowConfirmPassword(false)
    setError('')
    setShowPasswordModal(true)
  }

  async function handleChangePassword() {
    if (!editingUser) return

    if (!passwordData.oldPassword) {
      setError(t('currentPasswordRequired'))
      return
    }
    if (!passwordData.password) {
      setError(t('newPasswordRequired'))
      return
    }
    if (!validateAccountPassword(passwordData.password).isValid) {
      setError(passwordRuleHint)
      return
    }
    if (passwordData.password !== passwordData.confirmPassword) {
      setError(t('passwordsDoNotMatch'))
      return
    }

    setSaving(true)
    setError('')

    try {
      await apiPatch(`/api/users/${editingUser.id}`, {
        oldPassword: passwordData.oldPassword,
        password: passwordData.password,
      })
      setShowPasswordModal(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToChangePassword'))
    } finally {
      setSaving(false)
    }
  }

  // Passkeys
  function openPasskeyModal(user: UserData) {
    setEditingUser(user)
    setError('')
    fetchPasskeys(user.id)
    setShowPasskeyModal(true)
  }

  async function handleRegisterPasskey() {
    if (!editingUser) return

    setError('')
    setSaving(true)

    try {
      const options: PublicKeyCredentialCreationOptionsJSON = await apiPost('/api/auth/passkey/register/options', {})
      const attestation = await startRegistration({ optionsJSON: options })
      await apiPost('/api/auth/passkey/register/verify', attestation)
      await fetchPasskeys(editingUser.id)
    } catch (err: any) {
      if (err.name === 'NotAllowedError') {
        setError(t('cancelledOrTimedOut'))
      } else if (err.name === 'InvalidStateError') {
        setError(t('alreadyRegistered'))
      } else {
        setError(t('failedToRegisterPasskey'))
      }
    } finally {
      setSaving(false)
    }
  }

  async function handleDeletePasskey(passkeyId: string) {
    if (!editingUser || !await appConfirm(t('deletePasskeyConfirm'))) return

    try {
      await apiDelete(`/api/auth/passkey/${passkeyId}?userId=${editingUser.id}`)
      await fetchPasskeys(editingUser.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToDeletePasskey'))
    }
  }

  // Delete user
  function confirmDelete(user: UserData) {
    setDeleteTarget(user)
    setError('')
    setShowDeleteConfirm(true)
  }

  async function handleDelete() {
    if (!deleteTarget) return

    setSaving(true)
    setError('')

    try {
      await apiDelete(`/api/users/${deleteTarget.id}`)
      await fetchUsers()
      setShowDeleteConfirm(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToDeleteUser'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-normal">平台账号</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              这里是全部注册账号；能不能进后台看每行那枚「能进后台」，改的就是这一项
            </p>
          </div>
          <Button
            variant="default"
            size="default"
            onClick={() => {
              setNewUserData(EMPTY_NEW_USER)
              setShowPassword(false)
              setShowConfirmPassword(false)
              setError('')
              setShowAddUserModal(true)
            }}
          >
            <UserPlus className="w-4 h-4 sm:mr-2" />
            <span className="hidden sm:inline">添加账号</span>
          </Button>
        </div>

        {/* Search */}
        <div className="relative max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input
            placeholder={t('searchPlaceholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-9"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-form-type="other"
            data-lpignore="true"
            data-1p-ignore
          />
        </div>

        {/* Users Table */}
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          {loading ? (
            <div className="space-y-2 p-4" aria-busy="true">
              <span className="sr-only" role="status" aria-live="polite">正在加载成员…</span>
              {[0, 1, 2, 3, 4].map((index) => <div key={index} className="skeleton h-10 rounded-md" />)}
            </div>
          ) : listError ? (
            <div role="alert" className="px-4 py-8">
              <p className="text-sm font-medium text-destructive">{listError}</p>
              <p className="mt-1 text-sm text-muted-foreground">这一行不代表平台没有成员，只是这一次没读到。</p>
              <Button variant="outline" size="sm" className="mt-3" onClick={fetchUsers}>
                <RefreshCw className="w-4 h-4 mr-2" />
                重试
              </Button>
            </div>
          ) : filteredUsers.length === 0 ? (
            <div className="p-10 text-center text-sm text-muted-foreground">
              <p className="font-medium text-foreground">{t('noUsers')}</p>
              <p className="mt-1">
                {searchQuery ? t('noUsersSearch') : t('noUsersHint')}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[600px] text-sm">
                <caption className="sr-only">成员列表，共 {filteredUsers.length} 人</caption>
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-left text-xs text-muted-foreground">
                    <th scope="col" className="px-3 py-2 font-medium">成员</th>
                    <th scope="col" className="px-3 py-2 font-medium">登录账号</th>
                    <th scope="col" className="px-3 py-2 font-medium">项目可见范围</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredUsers.map((user) => (
                    <tr key={user.id} className="hover:bg-muted/40">
                      <th scope="row" className="px-3 py-1.5 text-left font-normal">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-medium">{user.name || user.username || user.phone || getDisplayEmail(user.email)}</span>
                          {/* 进不进后台看的是 isPlatformAdmin；role=ADMIN 是团队侧的角色，两者不是一回事。 */}
                          <span className={`rounded-full border px-2 py-0.5 text-xs ${user.isPlatformAdmin ? 'border-success-visible bg-success-visible text-success' : 'border-info-visible bg-info-visible text-info'}`}>
                            {user.isPlatformAdmin ? '能进后台' : '不进后台'}
                          </span>
                          {loggedInUser?.id === user.id && (
                            <span className="rounded-full border border-success-visible bg-success-visible px-2 py-0.5 text-xs text-success">
                              {t('you')}
                            </span>
                          )}
                        </span>
                        <PlatformCopyValue label="用户 ID" value={user.id} className="mt-1" />
                      </th>
                      <td className="max-w-[280px] truncate px-3 py-1.5 text-muted-foreground">
                        {getDisplayEmail(user.email) || user.phone}
                        {user.username && <span> · @{user.username}</span>}
                      </td>
                      <td className="px-3 py-1.5 text-muted-foreground">
                        {user.role === 'ADMIN'
                          ? '—'
                          : user.projectAccessScope === 'ALL_PROJECTS'
                            ? '团队全部项目'
                            : `指定 ${user.projectMemberships.length} 个项目`}
                      </td>
                      <td className="px-3 py-1.5">
                        <div className="flex items-center justify-end gap-0.5">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            onClick={() => openEditModal(user)}
                            title={t('editUser')}
                          >
                            <Edit className="w-4 h-4" />
                          </Button>
                          {loggedInUser?.id === user.id && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              onClick={() => openPasswordModal(user)}
                              title={t('changePassword')}
                            >
                              <KeyRound className="w-4 h-4" />
                            </Button>
                          )}
                          {passkeyAvailable && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              onClick={() => openPasskeyModal(user)}
                              title={t('managePasskeys')}
                            >
                              <Fingerprint className="w-4 h-4" />
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => confirmDelete(user)}
                            className="h-8 w-8 text-destructive hover:text-destructive hover:bg-destructive/10"
                            title={t('deleteUser')}
                          >
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </>

      {/* Add User Modal */}
      <Dialog open={showAddUserModal} onOpenChange={setShowAddUserModal}>
        <DialogContent className="sm:max-w-md max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UserPlus className="w-5 h-5 text-primary" />
              添加平台账号
            </DialogTitle>
            <DialogDescription>
              创建登录账号并设置项目访问范围
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto space-y-2 py-1">
            {error && (
              <div className="p-3 bg-destructive/10 border border-destructive/20 rounded-md flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-destructive flex-shrink-0" />
                <span className="text-sm text-destructive">{error}</span>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="newEmail">邮箱（与手机号二选一）</Label>
              <Input
                id="newEmail"
                type="email"
                placeholder={t('emailPlaceholder')}
                value={newUserData.email}
                onChange={(e) => setNewUserData(prev => ({ ...prev, email: e.target.value }))}
                autoComplete="off"
                data-form-type="other"
                data-lpignore="true"
                data-1p-ignore
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="newPhone">手机号（与邮箱二选一）</Label>
              <Input id="newPhone" type="tel" inputMode="numeric" maxLength={11} placeholder="用于手机号登录" value={newUserData.phone} onChange={(e) => setNewUserData(prev => ({ ...prev, phone: e.target.value.replace(/\D/g, '') }))} autoComplete="off" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="newUsername">{t('username')}</Label>
                <Input
                  id="newUsername"
                  placeholder={t('usernamePlaceholder')}
                  value={newUserData.username}
                  onChange={(e) => setNewUserData(prev => ({ ...prev, username: e.target.value }))}
                  autoComplete="off"
                  data-form-type="other"
                  data-lpignore="true"
                  data-1p-ignore
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="newName">{t('displayName')}</Label>
                <Input
                  id="newName"
                  placeholder={t('displayNamePlaceholder')}
                  value={newUserData.name}
                  onChange={(e) => setNewUserData(prev => ({ ...prev, name: e.target.value }))}
                  autoComplete="off"
                  data-form-type="other"
                  data-lpignore="true"
                  data-1p-ignore
                />
              </div>
            </div>
            <div className="space-y-2 border-t border-border pt-3">
              <Label>团队权限</Label>
              <div data-dialog-options="" className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1">
                {(['ADMIN', 'MEMBER'] as const).map((role) => (
                  <button
                    key={role}
                    type="button"
                    onClick={() => setNewUserData(prev => ({ ...prev, role, projectAccessScope: role === 'ADMIN' ? 'ALL_PROJECTS' : prev.projectAccessScope }))}
                    className={`rounded-sm text-sm font-medium transition-colors ${newUserData.role === role ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                  >
                    {role === 'ADMIN' ? '管理员' : '普通账号'}
                  </button>
                ))}
              </div>
              {newUserData.role === 'MEMBER' && (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" onClick={() => setNewUserData(prev => ({ ...prev, projectAccessScope: 'ALL_PROJECTS' }))} className={`rounded-md border p-3 text-left text-sm ${newUserData.projectAccessScope === 'ALL_PROJECTS' ? 'border-primary bg-primary/5' : 'border-border'}`}>团队全部项目</button>
                    <button type="button" onClick={() => setNewUserData(prev => ({ ...prev, projectAccessScope: 'ASSIGNED_ONLY' }))} className={`rounded-md border p-3 text-left text-sm ${newUserData.projectAccessScope === 'ASSIGNED_ONLY' ? 'border-primary bg-primary/5' : 'border-border'}`}>仅指定项目</button>
                  </div>
                  {newUserData.projectAccessScope === 'ASSIGNED_ONLY' && (
                    <div className="max-h-32 space-y-1 overflow-y-auto rounded-md border border-border p-2" aria-label="选择允许访问的项目">
                      {projects.length === 0 ? <p className="text-xs text-muted-foreground">暂无可分配项目</p> : projects.map((project) => (
                        <label key={project.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 text-sm hover:bg-muted">
                          <input type="checkbox" checked={newUserData.projectIds.includes(project.id)} onChange={(event) => setNewUserData(prev => ({ ...prev, projectIds: event.target.checked ? [...prev.projectIds, project.id] : prev.projectIds.filter((id) => id !== project.id) }))} />
                          <span className="font-mono text-muted-foreground">{project.projectCode}</span><span className="truncate">{project.title}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <label className="flex items-start gap-2 rounded-md border border-border p-3 text-sm">
                <input
                  type="checkbox"
                  checked={newUserData.isPlatformAdmin}
                  onChange={(event) => setNewUserData((prev) => ({ ...prev, isPlatformAdmin: event.target.checked }))}
                  className="mt-0.5"
                />
                <span><span className="block font-medium text-foreground">平台管理员</span><span className="text-muted-foreground">可访问平台后台并管理所有团队，仅授予受信任的运维账号。</span></span>
              </label>
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Label htmlFor="newPassword">{t('passwordRequired')}</Label>
                <div className="flex gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => generateRandomPassword(true)}
                    data-dialog-tool="" className="px-2"
                  >
                    <RefreshCw className="w-3 h-3 mr-1" />
                    {tc('generate')}
                  </Button>
                  {newUserData.password && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={tc('copy')}
                      onClick={() => copyPassword(newUserData.password)}
                      data-dialog-tool="" className="px-2"
                    >
                      {copiedPassword ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    </Button>
                  )}
                </div>
              </div>
              <div className="relative">
                <Input
                  id="newPassword"
                  type={showPassword ? 'text' : 'password'}
                  value={newUserData.password}
                  onChange={(e) => setNewUserData(prev => ({ ...prev, password: e.target.value }))}
                  maxLength={128}
                  className="pr-10"
                  autoComplete="new-password"
                  data-form-type="other"
                  data-lpignore="true"
                  data-1p-ignore
                />
                <button
                  type="button"
                  aria-label={showPassword ? t('hidePassword') : t('showPassword')}
                  onClick={() => setShowPassword(!showPassword)}
                  data-dialog-reveal="" className="text-muted-foreground hover:text-foreground"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="newConfirmPassword">{t('confirmPasswordRequired')}</Label>
              <div className="relative">
                <Input
                  id="newConfirmPassword"
                  type={showConfirmPassword ? 'text' : 'password'}
                  value={newUserData.confirmPassword}
                  onChange={(e) => setNewUserData(prev => ({ ...prev, confirmPassword: e.target.value }))}
                  maxLength={128}
                  className="pr-10"
                  autoComplete="new-password"
                  data-form-type="other"
                  data-lpignore="true"
                  data-1p-ignore
                />
                <button
                  type="button"
                  aria-label={showConfirmPassword ? t('hidePassword') : t('showPassword')}
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                  data-dialog-reveal="" className="text-muted-foreground hover:text-foreground"
                >
                  {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <PasswordRequirements password={newUserData.password} />
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">{tc('cancel')}</Button>
            </DialogClose>
            <Button onClick={handleAddUser} disabled={saving}>
              {saving ? tc('creating') : t('addUser')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit User Modal */}
      <Dialog open={showEditUserModal} onOpenChange={setShowEditUserModal}>
        <DialogContent className="sm:max-w-md max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Edit className="w-5 h-5 text-primary" />
              {t('editUserTitle')}
            </DialogTitle>
            <DialogDescription>
              {t('editUserDescription')}
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto space-y-2 py-1">
            {error && (
              <div className="p-3 bg-destructive/10 border border-destructive/20 rounded-md flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-destructive flex-shrink-0" />
                <span className="text-sm text-destructive">{error}</span>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="editEmail">邮箱（与手机号二选一）</Label>
              <Input
                id="editEmail"
                type="email"
                value={editFormData.email}
                onChange={(e) => setEditFormData(prev => ({ ...prev, email: e.target.value }))}
                autoComplete="off"
                data-form-type="other"
                data-lpignore="true"
                data-1p-ignore
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="editPhone">手机号</Label>
              <div className="relative">
                <Input id="editPhone" type="tel" inputMode="numeric" maxLength={11} placeholder="用于手机号登录" className="pr-10" value={editFormData.phone} onChange={(e) => setEditFormData(prev => ({ ...prev, phone: e.target.value.replace(/\D/g, '') }))} autoComplete="off" />
                <button
                  type="button"
                  onClick={() => void revealEditPhone()}
                  disabled={!editFormData.phone || revealingPhone}
                  title="查看完整号码（每次查看都记入安全审计）"
                  aria-label="查看完整号码"
                  data-dialog-reveal="" className="text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  {revealingPhone ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="editUsername">{t('username')}</Label>
                <Input
                  id="editUsername"
                  value={editFormData.username}
                  onChange={(e) => setEditFormData(prev => ({ ...prev, username: e.target.value }))}
                  autoComplete="off"
                  data-form-type="other"
                  data-lpignore="true"
                  data-1p-ignore
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="editName">{t('displayName')}</Label>
                <Input
                  id="editName"
                  value={editFormData.name}
                  onChange={(e) => setEditFormData(prev => ({ ...prev, name: e.target.value }))}
                  autoComplete="off"
                  data-form-type="other"
                  data-lpignore="true"
                  data-1p-ignore
                />
              </div>
            </div>
            <div className="space-y-2 border-t border-border pt-3">
              <Label>团队权限</Label>
              <div data-dialog-options="" className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1">
                {(['ADMIN', 'MEMBER'] as const).map((role) => (
                  <button
                    key={role}
                    type="button"
                    disabled={loggedInUser?.id === editingUser?.id}
                    onClick={() => setEditFormData(prev => ({ ...prev, role, projectAccessScope: role === 'ADMIN' ? 'ALL_PROJECTS' : prev.projectAccessScope }))}
                    className={`rounded-sm text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${editFormData.role === role ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
                  >
                    {role === 'ADMIN' ? '管理员' : '普通账号'}
                  </button>
                ))}
              </div>
              {editFormData.role === 'MEMBER' && (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" onClick={() => setEditFormData(prev => ({ ...prev, projectAccessScope: 'ALL_PROJECTS' }))} className={`rounded-md border p-3 text-left text-sm ${editFormData.projectAccessScope === 'ALL_PROJECTS' ? 'border-primary bg-primary/5' : 'border-border'}`}>查看团队全部项目</button>
                    <button type="button" onClick={() => setEditFormData(prev => ({ ...prev, projectAccessScope: 'ASSIGNED_ONLY' }))} className={`rounded-md border p-3 text-left text-sm ${editFormData.projectAccessScope === 'ASSIGNED_ONLY' ? 'border-primary bg-primary/5' : 'border-border'}`}>仅查看指定项目</button>
                  </div>
                  {editFormData.projectAccessScope === 'ASSIGNED_ONLY' && (
                    <div className="max-h-44 space-y-1 overflow-y-auto rounded-md border border-border p-2" aria-label="选择允许访问的项目">
                      {projects.length === 0 ? <p className="p-2 text-sm text-muted-foreground">暂无可分配项目</p> : projects.map((project) => (
                        <label key={project.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 text-sm hover:bg-muted">
                          <input type="checkbox" checked={editFormData.projectIds.includes(project.id)} onChange={(event) => setEditFormData(prev => ({ ...prev, projectIds: event.target.checked ? [...prev.projectIds, project.id] : prev.projectIds.filter((id) => id !== project.id) }))} />
                          <span className="font-mono text-muted-foreground">{project.projectCode}</span><span className="truncate">{project.title}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <label className="flex items-start gap-2 rounded-md border border-border p-3 text-sm">
                <input
                  type="checkbox"
                  checked={editFormData.isPlatformAdmin}
                  disabled={loggedInUser?.id === editingUser?.id}
                  onChange={(event) => setEditFormData((prev) => ({ ...prev, isPlatformAdmin: event.target.checked }))}
                  className="mt-0.5"
                />
                <span><span className="block font-medium text-foreground">平台管理员</span><span className="text-muted-foreground">可访问平台后台并管理所有团队。</span></span>
              </label>
            </div>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">{tc('cancel')}</Button>
            </DialogClose>
            <Button onClick={handleEditUser} disabled={saving}>
              {saving ? tc('saving') : tc('saveChanges')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Change Password Modal */}
      <Dialog open={showPasswordModal} onOpenChange={setShowPasswordModal}>
        <DialogContent className="sm:max-w-md max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="w-5 h-5 text-primary" />
              {t('changePasswordTitle')}
            </DialogTitle>
            <DialogDescription>
              {t('changePasswordDescription')}
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto space-y-4 py-4">
            {error && (
              <div className="p-3 bg-destructive/10 border border-destructive/20 rounded-md flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-destructive flex-shrink-0" />
                <span className="text-sm text-destructive">{error}</span>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="oldPassword">{t('currentPasswordStar')}</Label>
              <Input
                id="oldPassword"
                type="password"
                value={passwordData.oldPassword}
                onChange={(e) => setPasswordData(prev => ({ ...prev, oldPassword: e.target.value }))}
                autoComplete="current-password"
              />
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="password">{t('newPasswordStar')}</Label>
                <div className="flex gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => generateRandomPassword(false)}
                    data-dialog-tool="" className="px-2"
                  >
                    <RefreshCw className="w-3 h-3 mr-1" />
                    {tc('generate')}
                  </Button>
                  {passwordData.password && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={tc('copy')}
                      onClick={() => copyPassword(passwordData.password)}
                      data-dialog-tool="" className="px-2"
                    >
                      {copiedPassword ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    </Button>
                  )}
                </div>
              </div>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  value={passwordData.password}
                  onChange={(e) => setPasswordData(prev => ({ ...prev, password: e.target.value }))}
                  maxLength={128}
                  className="pr-10"
                  autoComplete="new-password"
                />
                <button
                  type="button"
                  aria-label={showPassword ? t('hidePassword') : t('showPassword')}
                  onClick={() => setShowPassword(!showPassword)}
                  data-dialog-reveal="" className="text-muted-foreground hover:text-foreground"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirmPassword">{t('confirmPasswordRequired')}</Label>
              <div className="relative">
                <Input
                  id="confirmPassword"
                  type={showConfirmPassword ? 'text' : 'password'}
                  value={passwordData.confirmPassword}
                  onChange={(e) => setPasswordData(prev => ({ ...prev, confirmPassword: e.target.value }))}
                  maxLength={128}
                  className="pr-10"
                  autoComplete="new-password"
                />
                <button
                  type="button"
                  aria-label={showConfirmPassword ? t('hidePassword') : t('showPassword')}
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                  data-dialog-reveal="" className="text-muted-foreground hover:text-foreground"
                >
                  {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <PasswordRequirements password={passwordData.password} />
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">{tc('cancel')}</Button>
            </DialogClose>
            <Button onClick={handleChangePassword} disabled={saving}>
              {saving ? t('changing') : t('changePasswordTitle')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Passkeys Modal */}
      <Dialog open={showPasskeyModal} onOpenChange={setShowPasskeyModal}>
        <DialogContent className="sm:max-w-md max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Fingerprint className="w-5 h-5 text-primary" />
              {t('passkeysTitle')}
            </DialogTitle>
            <DialogDescription>
              {t('passkeysDescription', { name: editingUser?.name || editingUser?.email || '' })}
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto space-y-4 py-4">
            {error && (
              <div className="p-3 bg-destructive/10 border border-destructive/20 rounded-md flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-destructive flex-shrink-0" />
                <span className="text-sm text-destructive">{error}</span>
              </div>
            )}

            {passkeys.length === 0 ? (
              <div className="text-center py-6 text-muted-foreground">
                <Fingerprint className="w-10 h-10 mx-auto mb-3 opacity-50" />
                <p className="text-sm">{t('noPasskeys')}</p>
                <p className="text-xs mt-1">{t('noPasskeysHint')}</p>
              </div>
            ) : (
              <div className="space-y-2">
                {passkeys.map((passkey) => (
                  <div
                    key={passkey.id}
                    className="flex items-center justify-between p-3 rounded-lg border border-border"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Fingerprint className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate">
                          {passkey.deviceType || t('unknownDevice')}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {t('added', { date: formatDate(passkey.createdAt) })}
                        </p>
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleDeletePasskey(passkey.id)}
                      className="text-destructive hover:text-destructive hover:bg-destructive/10"
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                ))}
              </div>
            )}

            {loggedInUser?.id === editingUser?.id && (
              <Button
                onClick={handleRegisterPasskey}
                disabled={saving}
                className="w-full"
              >
                <Plus className="w-4 h-4 mr-2" />
                {saving ? t('registering') : t('addNewPasskey')}
              </Button>
            )}

            {loggedInUser?.id !== editingUser?.id && (
              <p className="text-xs text-muted-foreground text-center">
                {t('passkeysOwnAccountOnly')}
              </p>
            )}
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">{tc('close')}</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Modal */}
      <Dialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Trash2 className="w-5 h-5 text-destructive" />
              {t('confirmDeleteTitle')}
            </DialogTitle>
            <DialogDescription>
              {t('confirmDeleteUser', { name: deleteTarget?.name || deleteTarget?.email || '' })}
            </DialogDescription>
          </DialogHeader>
          {error && (
            <div className="p-3 bg-destructive/10 border border-destructive/20 rounded-md flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-destructive flex-shrink-0" />
              <span className="text-sm text-destructive">{error}</span>
            </div>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">{tc('cancel')}</Button>
            </DialogClose>
            <Button variant="destructive" onClick={handleDelete} disabled={saving}>
              {saving ? tc('deleting') : t('deleteUserButton')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
