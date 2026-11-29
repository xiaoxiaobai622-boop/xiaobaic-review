'use client'

import { appConfirm } from '@/components/AppDialogProvider'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useTranslations } from 'next-intl'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { Mail, Phone, Edit, Trash2, Plus, Star, Check, Bell, BellOff, User, Eye } from 'lucide-react'
import { apiFetch, apiPost, apiPatch, apiDelete } from '@/lib/api-client'
import { maskPhoneDisplay } from '@/lib/phone-display'
import motion from '@/components/ui/surface-motion.module.css'
import { usePresence } from '@/hooks/usePresence'
import { cn } from '@/lib/utils'

interface Recipient {
  id?: string
  email: string | null
  phone: string | null
  name: string | null
  isPrimary: boolean
  receiveNotifications: boolean
}

interface CompanyContact {
  id: string
  name: string
  email: string | null
}

interface RecipientManagerProps {
  projectId: string
  companyId: string | null
  onError: (message: string) => void
  onRecipientsChange?: (recipients: Recipient[]) => void
}

export function RecipientManager({ projectId, companyId, onError, onRecipientsChange }: RecipientManagerProps) {
  const t = useTranslations('recipients')
  const tc = useTranslations('common')
  const [recipients, setRecipients] = useState<Recipient[]>([])
  const [loading, setLoading] = useState(false)
  const [showAddForm, setShowAddForm] = useState(false)
  const [newEmail, setNewEmail] = useState('')
  const [newName, setNewName] = useState('')
  const [newPhone, setNewPhone] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editEmail, setEditEmail] = useState('')
  const [editName, setEditName] = useState('')
  const [editPhone, setEditPhone] = useState('')
  // 列表里的客户号码只是掩码，展开要走带审计的接口。
  const [revealingPhone, setRevealingPhone] = useState(false)

  const loadRecipients = useCallback(async () => {
    setLoading(true)
    try {
      const response = await apiFetch(`/api/projects/${projectId}/recipients`)
      if (response.ok) {
        const data = await response.json()
        const loadedRecipients = data.recipients || []
        setRecipients(loadedRecipients)
        onRecipientsChange?.(loadedRecipients)
      }
    } catch (error) {
      // Failed to load recipients - will show empty state
    } finally {
      setLoading(false)
    }
  }, [projectId, onRecipientsChange])

  useEffect(() => {
    loadRecipients()
  }, [loadRecipients])

  // Load company contacts for autocomplete
  const [companyContacts, setCompanyContacts] = useState<CompanyContact[]>([])
  const [showContactDropdown, setShowContactDropdown] = useState(false)

  useEffect(() => {
    if (!showContactDropdown) return
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setShowContactDropdown(false)
    }
    document.addEventListener('keydown', handleEscape, true)
    return () => document.removeEventListener('keydown', handleEscape, true)
  }, [showContactDropdown])
  const nameInputRef = useRef<HTMLDivElement>(null)
  // 展开号码用的是编辑面板当前那一行，请求回来时得确认还是同一行。
  const revealTargetRef = useRef<string | null>(null)

  useEffect(() => {
    async function loadCompanyContacts() {
      if (!companyId) {
        setCompanyContacts([])
        return
      }

      try {
        const response = await apiFetch(`/api/clients/${companyId}`)
        if (response.ok) {
          const data = await response.json()
          setCompanyContacts(data.company?.contacts || [])
        }
      } catch {
        // Silently fail - autocomplete just won't work
      }
    }

    loadCompanyContacts()
  }, [companyId])

  // Close dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (nameInputRef.current && !nameInputRef.current.contains(event.target as Node)) {
        setShowContactDropdown(false)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  // Filter contacts based on current input
  const filteredContacts = companyContacts.filter(contact =>
    contact.name.toLowerCase().includes(newName.toLowerCase())
  )
  const contactDropdownOpen = showContactDropdown && filteredContacts.length > 0
  const contactDropdownPresence = usePresence(contactDropdownOpen, 130)

  function handleSelectContact(contact: CompanyContact) {
    setNewName(contact.name)
    setNewEmail(contact.email || '')
    setShowContactDropdown(false)
  }

  const addRecipient = async () => {
    if (!newEmail && !newPhone && !newName) {
      onError(t('enterNameOrEmail'))
      return
    }

    if (newEmail && !newEmail.includes('@')) {
      onError(t('invalidEmail'))
      return
    }
    if (newPhone && !/^1[3-9]\d{9}$/.test(newPhone)) {
      onError('请输入正确的 11 位手机号')
      return
    }

    try {
      await apiPost(`/api/projects/${projectId}/recipients`, {
        email: newEmail || null,
        phone: newPhone || null,
        name: newName || null,
        isPrimary: recipients.length === 0,
      })

      setNewEmail('')
      setNewName('')
      setNewPhone('')
      setShowAddForm(false)
      await loadRecipients()
    } catch (error) {
      onError(error instanceof Error ? error.message : t('failedToAdd'))
    }
  }

  const deleteRecipient = async (recipientId: string) => {
    if (!await appConfirm(t('removeConfirm'))) {
      return
    }

    try {
      await apiDelete(`/api/projects/${projectId}/recipients/${recipientId}`)
      await loadRecipients()
    } catch (error) {
      onError(error instanceof Error ? error.message : t('failedToDelete'))
    }
  }

  const setPrimary = async (recipientId: string) => {
    try {
      await apiPatch(`/api/projects/${projectId}/recipients/${recipientId}`, { isPrimary: true })
      await loadRecipients()
    } catch (error) {
      onError(error instanceof Error ? error.message : t('failedToSetPrimary'))
    }
  }

  const toggleNotifications = async (recipientId: string, currentValue: boolean) => {
    try {
      await apiPatch(`/api/projects/${projectId}/recipients/${recipientId}`, { receiveNotifications: !currentValue })
      await loadRecipients()
    } catch (error) {
      onError(error instanceof Error ? error.message : t('failedToUpdateNotifications'))
    }
  }

  const startEdit = (recipient: Recipient) => {
    setEditingId(recipient.id!)
    revealTargetRef.current = recipient.id!
    setEditEmail(recipient.email || '')
    setEditName(recipient.name || '')
    setEditPhone(recipient.phone || '')
  }

  const cancelEdit = () => {
    setEditingId(null)
    revealTargetRef.current = null
    setEditEmail('')
    setEditName('')
    setEditPhone('')
  }

  const revealEditPhone = async () => {
    const targetId = revealTargetRef.current
    if (!targetId) return
    setRevealingPhone(true)
    try {
      const data = await apiPost<{ phone: string | null }>(
        `/api/projects/${projectId}/recipients/${targetId}/reveal-phone`, {})
      // 这一趟请求还没回来时面板可能已经换成了另一行：号码只写回它所属的那一行。
      if (revealTargetRef.current === targetId) setEditPhone(data.phone || '')
    } catch (error) {
      onError(error instanceof Error ? error.message : '无法获取手机号')
    } finally {
      setRevealingPhone(false)
    }
  }

  const saveEdit = async () => {
    if (!editingId) return

    if (!editEmail && !editPhone && !editName) {
      onError(t('enterNameOrEmail'))
      return
    }

    if (editEmail && !editEmail.includes('@')) {
      onError(t('invalidEmail'))
      return
    }
    if (editPhone && !editPhone.includes('*') && !/^1[3-9]\d{9}$/.test(editPhone)) {
      onError('请输入正确的 11 位手机号')
      return
    }

    try {
      await apiPatch(`/api/projects/${projectId}/recipients/${editingId}`, {
        name: editName || null,
        email: editEmail || null,
        // 掩码原样留着就是「这一栏没动」：提交它是写进一个假号码，提交空值等于解绑客户的手机号。
        ...(editPhone.includes('*') ? {} : { phone: editPhone || null }),
      })

      cancelEdit()
      await loadRecipients()
    } catch (error) {
      onError(error instanceof Error ? error.message : t('failedToUpdate'))
    }
  }

  if (loading) {
    return (
      <div className="text-sm text-muted-foreground py-4 text-center">
        {t('loadingRecipients')}
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <Label>{t('title')}</Label>
          <p className="text-xs text-muted-foreground mt-1">
            {t('description')}
          </p>
        </div>
        <Button
          type="button"
          variant="default"
          size="sm"
          onClick={() => setShowAddForm(true)}
          disabled={showAddForm}
        >
          <Plus className="w-4 h-4 sm:mr-2" />
          <span className="hidden sm:inline">{t('addRecipient')}</span>
        </Button>
      </div>

      {recipients.length === 0 && !showAddForm ? (
        <div className="text-sm text-muted-foreground py-4 text-center border border-dashed rounded-lg">
          {t('noRecipients')} &quot;{t('addRecipient')}&quot; {t('toAddOne')}
        </div>
      ) : (
        <div className="space-y-2">
          {recipients.map((recipient) => (
            <div key={recipient.id} className="border rounded-lg bg-card">
              {editingId === recipient.id ? (
                <div className="p-4 space-y-3">
                  <div className="space-y-2">
                    <Label htmlFor={`edit-name-${recipient.id}`}>{t('clientName')}</Label>
                    <Input
                      id={`edit-name-${recipient.id}`}
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      placeholder={t('clientNamePlaceholder')}
                      autoFocus
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor={`edit-phone-${recipient.id}`}>手机号</Label>
                    <div className="relative">
                      <Input id={`edit-phone-${recipient.id}`} type="tel" inputMode="numeric" maxLength={11} className="pr-10" value={editPhone} onChange={(e) => setEditPhone(e.target.value.replace(/\D/g, ''))} placeholder="用于客户中心验证码登录" />
                      <button
                        type="button"
                        onClick={() => void revealEditPhone()}
                        disabled={!editPhone || revealingPhone}
                        title="查看完整号码（每次查看都记入安全审计）"
                        aria-label="查看完整号码"
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground disabled:opacity-50"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor={`edit-email-${recipient.id}`}>{t('clientEmail')}</Label>
                    <Input
                      id={`edit-email-${recipient.id}`}
                      type="email"
                      value={editEmail}
                      onChange={(e) => setEditEmail(e.target.value)}
                      placeholder={t('clientEmailPlaceholder')}
                    />
                  </div>
                  <div className="flex gap-2">
                    <Button type="button" onClick={saveEdit} size="sm">
                      <Check className="w-4 h-4 mr-2" />
                      {tc('save')}
                    </Button>
                    <Button type="button" variant="outline" size="sm" onClick={cancelEdit}>
                      {tc('cancel')}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 p-3">
                  <div className="flex-1 space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <Mail className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                      <span className="text-sm font-medium truncate">
                        {recipient.name || recipient.email || t('clientName')}
                      </span>
                      {recipient.isPrimary && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-primary/10 text-primary">
                          <Star className="w-3 h-3 mr-1" />
                          {t('primary')}
                        </span>
                      )}
                      {recipient.email && !recipient.receiveNotifications && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-muted text-muted-foreground">
                          {t('unsubscribed')}
                        </span>
                      )}
                    </div>
                    {recipient.name && recipient.email && (
                      <div className="flex items-center gap-2 pl-6">
                        <span className="text-xs text-muted-foreground truncate">{recipient.email}</span>
                      </div>
                    )}
                    {recipient.phone && (
                      <div className="flex items-center gap-2 pl-6 text-xs text-muted-foreground">
                        <Phone className="w-3.5 h-3.5" />{maskPhoneDisplay(recipient.phone)}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2 sm:ml-auto">
                    {!recipient.isPrimary && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setPrimary(recipient.id!)}
                        title={t('setAsPrimary')}
                      >
                        <Star className="w-4 h-4" />
                      </Button>
                    )}
                    {recipient.email && (
                      <Button
                        type="button"
                        variant={recipient.receiveNotifications ? "ghost" : "outline"}
                        size="sm"
                        onClick={() => toggleNotifications(recipient.id!, recipient.receiveNotifications)}
                        title={recipient.receiveNotifications ? t('notificationsEnabled') : t('notificationsDisabled')}
                        className={!recipient.receiveNotifications ? "text-muted-foreground" : ""}
                      >
                        {recipient.receiveNotifications ? (
                          <Bell className="w-4 h-4 text-green-600" />
                        ) : (
                          <BellOff className="w-4 h-4" />
                        )}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => startEdit(recipient)}
                      title={t('editRecipient')}
                    >
                      <Edit className="w-4 h-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => deleteRecipient(recipient.id!)}
                      title={t('removeRecipient')}
                      className="text-destructive hover:text-destructive"
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ))}

          {showAddForm && (
            <div className="p-4 border-2 border-dashed rounded-lg space-y-3">
              <div className="space-y-2">
                <Label htmlFor="newRecipientName">{t('clientName')}</Label>
                <div className="relative" ref={nameInputRef}>
                  <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
                  <Input
                    id="newRecipientName"
                    type="text"
                    value={newName}
                    onChange={(e) => {
                      setNewName(e.target.value)
                      if (companyContacts.length > 0) {
                        setShowContactDropdown(true)
                      }
                    }}
                    onFocus={() => {
                      if (companyContacts.length > 0) {
                        setShowContactDropdown(true)
                      }
                    }}
                    placeholder={t('clientNamePlaceholder')}
                    className="pl-9"
                    autoFocus
                    autoComplete="off"
                  />
                  
                  {/* Contact autocomplete dropdown */}
                  {contactDropdownPresence.mounted && (
                    <div
                      data-state={contactDropdownPresence.state}
                      data-side="bottom"
                      aria-hidden={!contactDropdownOpen || undefined}
                      inert={!contactDropdownOpen || undefined}
                      className={cn(
                        motion.surface,
                        motion.anchored,
                        'absolute z-50 w-full mt-1 origin-top bg-popover border border-border rounded-md shadow-lg max-h-48 overflow-y-auto',
                      )}
                    >
                      {filteredContacts.map((contact) => (
                        <button
                          key={contact.id}
                          type="button"
                          className="flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-accent"
                          onClick={() => handleSelectContact(contact)}
                        >
                          <User className="w-4 h-4 text-muted-foreground flex-shrink-0" />
                          <div className="flex-1 min-w-0">
                            <p className="font-medium truncate">{contact.name}</p>
                            {contact.email && (
                              <p className="text-xs text-muted-foreground truncate">{contact.email}</p>
                            )}
                          </div>
                          <Plus className="w-4 h-4 text-muted-foreground" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {companyId && companyContacts.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {t('searchCompanyContacts', { count: companyContacts.length })}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="newRecipientPhone">手机号</Label>
                <Input id="newRecipientPhone" type="tel" inputMode="numeric" maxLength={11} value={newPhone} onChange={(e) => setNewPhone(e.target.value.replace(/\D/g, ''))} placeholder="用于客户中心验证码登录" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="newRecipientEmail">{t('clientEmail')}</Label>
                <Input
                  id="newRecipientEmail"
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder={t('clientEmailPlaceholder')}
                />
              </div>
              <div className="flex gap-2">
                <Button
                  type="button"
                  onClick={addRecipient}
                  size="sm"
                  disabled={!newEmail && !newPhone && !newName}
                >
                  <Plus className="w-4 h-4 mr-2" />
                  {tc('add')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setShowAddForm(false)
                    setNewEmail('')
                    setNewName('')
                    setNewPhone('')
                  }}
                >
                  {tc('cancel')}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
