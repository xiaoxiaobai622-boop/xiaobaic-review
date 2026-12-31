'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import ui from '@/components/TeamSection.module.css'
import { SharedHover } from '@/components/ui/SharedHover'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogClose } from '@/components/ui/dialog'
import { Building2, Plus, Search, Users, Trash2, Edit, FolderKanban, User, Mail, ChevronRight, RefreshCw, AlertCircle, Check, Globe } from 'lucide-react'
import { apiFetch, apiPost, apiPatch, apiDelete } from '@/lib/api-client'
import TeamSelect from '@/components/TeamSelect'
import { SelectItem } from '@/components/ui/select'
import pop from '@/components/TeamPopup.module.css'
import { SUPPORTED_LOCALES, LOCALE_NAMES } from '@/i18n/supported-locales'
import { logError } from '@/lib/logging'
import { useSmoothLoading } from '@/hooks/useSmoothLoading'

interface ClientContact {
  id: string
  name: string
  email: string | null
  language: string | null
  companyId: string
}

interface ClientCompany {
  id: string
  name: string
  contacts: ClientContact[]
  _count: {
    projects: number
  }
}

const FORM_ERROR_BANNER_CLASS_NAME = 'p-3 bg-destructive/10 border border-destructive/20 rounded-md flex items-center gap-2'
const FORM_ERROR_BANNER_WITH_MARGIN_CLASS_NAME = 'mb-4 p-3 bg-destructive/10 border border-destructive/20 rounded-md flex items-center gap-2'

export default function ClientsPage() {
  const t = useTranslations('clients')
  const tc = useTranslations('common')
  const [companies, setCompanies] = useState<ClientCompany[]>([])
  const [loading, setLoading] = useState(true)
  const showSkeleton = useSmoothLoading(loading)
  const [loadError, setLoadError] = useState('')
  // 已发出/已加载过的关键字；React 严格模式下 effect 会跑两遍，靠它去重。
  const loadedQueryRef = useRef<string | null>(null)
  // 翻译函数每次渲染都可能换身份；放进依赖会让首次挂载多打一次列表请求。
  const tcRef = useRef(tc)
  useEffect(() => { tcRef.current = tc })
  const [searchQuery, setSearchQuery] = useState('')
  
  // Modal states
  const [showAddCompanyModal, setShowAddCompanyModal] = useState(false)
  const [showEditCompanyModal, setShowEditCompanyModal] = useState(false)
  const [showContactsModal, setShowContactsModal] = useState(false)
  const [showAddContactModal, setShowAddContactModal] = useState(false)
  const [showEditContactModal, setShowEditContactModal] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  
  // Form states
  const [newCompanyName, setNewCompanyName] = useState('')
  const [editingCompany, setEditingCompany] = useState<ClientCompany | null>(null)
  const [selectedCompany, setSelectedCompany] = useState<ClientCompany | null>(null)
  const [newContactName, setNewContactName] = useState('')
  const [newContactEmail, setNewContactEmail] = useState('')
  const [newContactLanguage, setNewContactLanguage] = useState('')
  const [editingContact, setEditingContact] = useState<ClientContact | null>(null)
  const contactFormOpen = showAddContactModal || showEditContactModal || showDeleteConfirm
  const [deleteTarget, setDeleteTarget] = useState<{ type: 'company' | 'contact'; id: string; name: string } | null>(null)
  
  // Action states
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [backfillStats, setBackfillStats] = useState<string | null>(null)
  const [backfilling, setBackfilling] = useState(false)

  const loadCompanies = useCallback(async (options?: { force?: boolean }) => {
    if (!options?.force && loadedQueryRef.current === searchQuery) return
    loadedQueryRef.current = searchQuery
    try {
      const url = searchQuery
        ? `/api/clients?search=${encodeURIComponent(searchQuery)}`
        : '/api/clients'
      const response = await apiFetch(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = await response.json()
      setCompanies(data.companies || [])
      setLoadError('')
    } catch (err) {
      logError('Failed to load companies:', err)
      setLoadError(tcRef.current('failedToLoad'))
    } finally {
      setLoading(false)
    }
  }, [searchQuery])

  useEffect(() => {
    void loadCompanies()
  }, [loadCompanies])

  // Debounced search
  useEffect(() => {
    const timer = setTimeout(() => { void loadCompanies() }, 300)
    return () => clearTimeout(timer)
  }, [loadCompanies])

  function renderFormError(bannerClassName: string) {
    if (!error) return null
    return (
      <div className={bannerClassName}>
        <AlertCircle className="w-4 h-4 text-destructive" />
        <span className="text-sm text-destructive">{error}</span>
      </div>
    )
  }

  async function refreshSelectedCompany(companyId: string) {
    const response = await apiFetch(`/api/clients/${companyId}`)
    if (response.ok) {
      const data = await response.json()
      setSelectedCompany(data.company)
    }
  }

  async function handleAddCompany() {
    if (!newCompanyName.trim()) {
      setError(t('companyNameRequired'))
      return
    }

    setSaving(true)
    setError('')

    try {
      const response = await apiPost('/api/clients', { name: newCompanyName.trim() })
      setCompanies(prev => [...prev, response.company].sort((a, b) => a.name.localeCompare(b.name)))
      setNewCompanyName('')
      setShowAddCompanyModal(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToAddCompany'))
    } finally {
      setSaving(false)
    }
  }

  async function handleEditCompany() {
    if (!editingCompany || !newCompanyName.trim()) {
      setError(t('companyNameRequired'))
      return
    }

    setSaving(true)
    setError('')

    try {
      const response = await apiPatch(`/api/clients/${editingCompany.id}`, { name: newCompanyName.trim() })
      setCompanies(prev =>
        prev.map(c => c.id === editingCompany.id ? response.company : c)
          .sort((a, b) => a.name.localeCompare(b.name))
      )
      setNewCompanyName('')
      setEditingCompany(null)
      setShowEditCompanyModal(false)

      // Update selected company if viewing contacts
      if (selectedCompany?.id === editingCompany.id) {
        setSelectedCompany(response.company)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToUpdateCompany'))
    } finally {
      setSaving(false)
    }
  }

  async function handleAddContact() {
    if (!selectedCompany || !newContactName.trim()) {
      setError(t('contactNameRequired'))
      return
    }

    setSaving(true)
    setError('')

    try {
      await apiPost(`/api/clients/${selectedCompany.id}/contacts`, {
        name: newContactName.trim(),
        email: newContactEmail.trim() || null,
        language: newContactLanguage && newContactLanguage !== 'default' ? newContactLanguage : null
      })

      // Reload companies to get updated contacts
      await loadCompanies()

      // Reload selected company contacts
      await refreshSelectedCompany(selectedCompany.id)

      setNewContactName('')
      setNewContactEmail('')
      setNewContactLanguage('')
      setShowAddContactModal(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToAddContact'))
    } finally {
      setSaving(false)
    }
  }

  async function handleEditContact() {
    if (!selectedCompany || !editingContact || !newContactName.trim()) {
      setError(t('contactNameRequired'))
      return
    }

    setSaving(true)
    setError('')

    try {
      await apiPatch(`/api/clients/${selectedCompany.id}/contacts/${editingContact.id}`, {
        name: newContactName.trim(),
        email: newContactEmail.trim() || null,
        language: newContactLanguage && newContactLanguage !== 'default' ? newContactLanguage : null
      })

      // Reload selected company contacts
      await refreshSelectedCompany(selectedCompany.id)

      setNewContactName('')
      setNewContactEmail('')
      setNewContactLanguage('')
      setEditingContact(null)
      setShowEditContactModal(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToUpdateContact'))
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return
    
    setSaving(true)
    setError('')
    
    try {
      if (deleteTarget.type === 'company') {
        await apiDelete(`/api/clients/${deleteTarget.id}`)
        setCompanies(prev => prev.filter(c => c.id !== deleteTarget.id))
        if (selectedCompany?.id === deleteTarget.id) {
          setSelectedCompany(null)
          setShowContactsModal(false)
        }
      } else if (selectedCompany) {
        await apiDelete(`/api/clients/${selectedCompany.id}/contacts/${deleteTarget.id}`)
        // Reload selected company contacts
        await refreshSelectedCompany(selectedCompany.id)
      }
      
      setDeleteTarget(null)
      setShowDeleteConfirm(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToDelete'))
    } finally {
      setSaving(false)
    }
  }

  async function handleBackfill() {
    setBackfilling(true)
    setBackfillStats(null)
    
    try {
      const response = await apiPost('/api/clients/backfill', {})
      setBackfillStats(response.message)
      await loadCompanies()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('failedToBackfill'))
    } finally {
      setBackfilling(false)
    }
  }

  function openEditCompany(company: ClientCompany) {
    setEditingCompany(company)
    setNewCompanyName(company.name)
    setError('')
    setShowEditCompanyModal(true)
  }

  function openContactsModal(company: ClientCompany) {
    setSelectedCompany(company)
    setError('')
    setShowContactsModal(true)
  }

  function openAddContact() {
    setNewContactName('')
    setNewContactEmail('')
    setNewContactLanguage('')
    setError('')
    setShowAddContactModal(true)
  }

  function openEditContact(contact: ClientContact) {
    setEditingContact(contact)
    setNewContactName(contact.name)
    setNewContactEmail(contact.email || '')
    setNewContactLanguage(contact.language || '')
    setError('')
    setShowEditContactModal(true)
  }

  function confirmDelete(type: 'company' | 'contact', id: string, name: string) {
    setDeleteTarget({ type, id, name })
    setError('')
    setShowDeleteConfirm(true)
  }

  if (showSkeleton) return (
    <div className={ui.loading} aria-busy="true">
      <span className="sr-only" role="status">{tc('loading')}</span>
      {Array.from({length:6},(_,i)=><div key={i} className="skeleton h-12 rounded-md"/>)}
    </div>
  )

  return (
    <div>
      <div className={ui.page}>
        <header className={ui.header}>
          <h1>{t('title')}</h1>
          <div className={ui.actions}>
            <Button
              variant="outline"
              size="default"
              onClick={handleBackfill}
              disabled={backfilling}
              title={t('syncTitle')}
              aria-label={t('syncTitle')}
            >
              {backfilling ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <RefreshCw className="w-4 h-4" />
              )}
              <span className={ui.importLabel}>{t('syncExisting')}</span>
            </Button>
            <Button
              variant="default"
              size="default"
              onClick={() => {
                setNewCompanyName('')
                setError('')
                setShowAddCompanyModal(true)
              }}
              aria-label={t('addCompany')}
            >
              <Plus className="w-4 h-4" />
              <span className="max-[390px]:sr-only">{t('addCompany')}</span>
            </Button>
          </div>

        </header>
        {backfillStats && (
          <div className="mb-4 p-3 bg-success-visible border border-success-visible rounded-md flex items-center gap-2">
            <Check className="w-4 h-4 text-success" />
            <span className="text-sm text-success">{backfillStats}</span>
          </div>
        )}
        

        <div className={ui.tools}>
          <div className={ui.search}>
            <Search size={16} aria-hidden="true"/>
            <Input
              aria-label={t('searchPlaceholder')} placeholder={t('searchPlaceholder')}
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
          <span className={ui.count}>{t('description')}</span>
        </div>
        {loadError && companies.length === 0 ? (
          <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-6 text-center">
            <AlertCircle className="mx-auto mb-2 h-6 w-6 text-destructive" />
            <p className="text-sm text-destructive">{loadError}</p>
            <Button variant="outline" size="sm" className="mt-3" onClick={() => { setLoading(true); void loadCompanies({ force: true }) }}>{tc('retry')}</Button>
          </div>
        ) : companies.length === 0 ? (
          <div className="text-center py-12 text-muted-foreground">
            <Building2 className="w-12 h-12 mx-auto mb-4 opacity-50" />
            <p className="font-medium">{t('noClients')}</p>
            <p className="text-sm mt-1">{t('noClientsHint')}</p>
          </div>
        ) : (

          <ul className={ui.directory}>
            {companies.map(company=><li key={company.id}>
              <button type="button" className={ui.company} onClick={()=>openContactsModal(company)}>
                <Building2 size={17} aria-hidden="true"/>
                <strong>{company.name}</strong>
              </button>
              <span className={ui.directoryStat}><Users size={15} aria-hidden="true"/>{t('contactCount',{count:company.contacts.length})}</span>
              <span className={ui.directoryStat}><FolderKanban size={15} aria-hidden="true"/>{t('projectCount',{count:company._count.projects})}</span>
              <div className={ui.directoryActions}>
                <SharedHover className="flex items-center gap-1" radius={8} graceMs={80}>
                  <Button variant="ghost" size="sm" data-hover-item="" className="[&[data-hover-item]]:hover:bg-transparent" onClick={()=>openContactsModal(company)}>
                    {t('contacts')}<ChevronRight size={15}/>
                  </Button>
                  <Button variant="ghost" size="icon" data-hover-item="" className="[&[data-hover-item]]:hover:bg-transparent" title={t('editCompany')} aria-label={t('editCompany')} onClick={()=>openEditCompany(company)}><Edit size={16}/></Button>
                </SharedHover>
                <Button variant="ghost" size="icon" className="hover:bg-destructive/10 hover:text-destructive" title={t('deleteCompany')} aria-label={t('deleteCompany')} onClick={()=>confirmDelete('company',company.id,company.name)}><Trash2 size={16}/></Button>
              </div>
            </li>)}
          </ul>
        )}
      </div>

      {/* Add Company Modal */}
      <Dialog open={showAddCompanyModal} onOpenChange={setShowAddCompanyModal}>
        <DialogContent className={pop.dialog}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Building2 className="w-5 h-5 text-primary" />
              {t('addClientCompany')}
            </DialogTitle>
            <DialogDescription>
              {t('addClientCompanyDescription')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {renderFormError(FORM_ERROR_BANNER_CLASS_NAME)}
            <div className="space-y-2">
              <Label htmlFor="companyName">{t('companyName')}</Label>
              <Input
                id="companyName"
                placeholder={t('companyNamePlaceholder')}
                value={newCompanyName}
                onChange={(e) => setNewCompanyName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) handleAddCompany() }}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-form-type="other"
                data-lpignore="true"
                data-1p-ignore
              />
            </div>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">{tc('cancel')}</Button>
            </DialogClose>
            <Button onClick={handleAddCompany} disabled={saving}>
              {saving ? tc('adding') : t('addCompany')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Company Modal */}
      <Dialog open={showEditCompanyModal} onOpenChange={setShowEditCompanyModal}>
        <DialogContent className={pop.dialog}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Edit className="w-5 h-5 text-primary" />
              {t('editCompanyTitle')}
            </DialogTitle>
            <DialogDescription>
              {t('editCompanyDescription')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {renderFormError(FORM_ERROR_BANNER_CLASS_NAME)}
            <div className="space-y-2">
              <Label htmlFor="editCompanyName">{t('companyName')}</Label>
              <Input
                id="editCompanyName"
                value={newCompanyName}
                onChange={(e) => setNewCompanyName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) handleEditCompany() }}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-form-type="other"
                data-lpignore="true"
                data-1p-ignore
              />
            </div>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">{tc('cancel')}</Button>
            </DialogClose>
            <Button onClick={handleEditCompany} disabled={saving}>
              {saving ? tc('saving') : tc('saveChanges')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Contacts Modal */}
      <Dialog open={showContactsModal} onOpenChange={setShowContactsModal}>
        <DialogContent
          className={`${pop.dialog} ${pop.contacts} ${contactFormOpen ? pop.covered : ''}`}
          overlayProps={{ className: contactFormOpen ? pop.covered : undefined }}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Building2 className="w-5 h-5 text-primary" />
              {selectedCompany?.name}
            </DialogTitle>
            <DialogDescription>
              {t('manageContacts')}
            </DialogDescription>
          </DialogHeader>
          <div>
            {renderFormError(FORM_ERROR_BANNER_WITH_MARGIN_CLASS_NAME)}
            
            <div className="flex justify-between items-center mb-3">
              <span className="text-sm font-medium">{t('contacts')}</span>
              <Button data-dialog-action="" variant="outline" onClick={openAddContact}>
                <Plus className="w-4 h-4 mr-1" />
                {t('addContact')}
              </Button>
            </div>
            
            {selectedCompany?.contacts.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                <User className="w-8 h-8 mx-auto mb-2 opacity-50" />
                <p className="text-sm">{t('noContacts')}</p>
              </div>
            ) : (
              <div className={pop.contactList}>
                {selectedCompany?.contacts.map((contact) => (
                  <div
                    key={contact.id}
                    className="flex items-center justify-between"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="p-1.5 rounded bg-muted">
                        <User className="w-3 h-3" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate">{contact.name}</p>
                        {contact.email && (
                          <p className="text-xs text-muted-foreground flex items-center gap-1 truncate">
                            <Mail className="w-3 h-3" />
                            {contact.email}
                          </p>
                        )}
                        {contact.language && (
                          <p className="text-xs text-muted-foreground flex items-center gap-1 truncate">
                            <Globe className="w-3 h-3" />
                            {LOCALE_NAMES[contact.language] || contact.language}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        data-dialog-icon="" aria-label={tc('edit')}
                        onClick={() => openEditContact(contact)}
                      >
                        <Edit className="w-3 h-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        data-dialog-icon="" aria-label={tc('delete')} className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                        onClick={() => confirmDelete('contact', contact.id, contact.name)}
                      >
                        <Trash2 className="w-3 h-3" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">{tc('close')}</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Contact Modal */}
      <Dialog open={showAddContactModal} onOpenChange={setShowAddContactModal}>
        <DialogContent className={pop.dialog}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <User className="w-5 h-5 text-primary" />
              {t('addContact')}
            </DialogTitle>
            <DialogDescription>
              {t('addContactDescription', { company: selectedCompany?.name ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {renderFormError(FORM_ERROR_BANNER_CLASS_NAME)}
            <div className="space-y-2">
              <Label htmlFor="contactName">{t('contactName')}</Label>
              <Input
                id="contactName"
                placeholder={t('contactNamePlaceholder')}
                value={newContactName}
                onChange={(e) => setNewContactName(e.target.value)}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-form-type="other"
                data-lpignore="true"
                data-1p-ignore
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="contactEmail">{t('contactEmail')}</Label>
              <Input
                id="contactEmail"
                type="email"
                placeholder={t('contactEmailPlaceholder')}
                value={newContactEmail}
                onChange={(e) => setNewContactEmail(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) handleAddContact() }}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-form-type="other"
                data-lpignore="true"
                data-1p-ignore
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="contactLanguage">{t('contactLanguage')}</Label>
              <TeamSelect id="contactLanguage" value={newContactLanguage || 'default'} onValueChange={setNewContactLanguage} placeholder={t('contactLanguageDefault')}>
                  <SelectItem value="default">{t('contactLanguageDefault')}</SelectItem>
                  {SUPPORTED_LOCALES.map(code => (
                    <SelectItem key={code} value={code}>
                      {LOCALE_NAMES[code] || code}
                    </SelectItem>
                  ))}
              </TeamSelect>
              <p className="text-xs text-muted-foreground">{t('contactLanguageHint')}</p>
            </div>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">{tc('cancel')}</Button>
            </DialogClose>
            <Button onClick={handleAddContact} disabled={saving}>
              {saving ? tc('adding') : t('addContact')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit Contact Modal */}
      <Dialog open={showEditContactModal} onOpenChange={setShowEditContactModal}>
        <DialogContent className={pop.dialog}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Edit className="w-5 h-5 text-primary" />
              {t('editContact')}
            </DialogTitle>
            <DialogDescription>
              {t('editContactDescription')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            {renderFormError(FORM_ERROR_BANNER_CLASS_NAME)}
            <div className="space-y-2">
              <Label htmlFor="editContactName">{t('contactName')}</Label>
              <Input
                id="editContactName"
                value={newContactName}
                onChange={(e) => setNewContactName(e.target.value)}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-form-type="other"
                data-lpignore="true"
                data-1p-ignore
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="editContactEmail">{t('contactEmail')}</Label>
              <Input
                id="editContactEmail"
                type="email"
                value={newContactEmail}
                onChange={(e) => setNewContactEmail(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) handleEditContact() }}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-form-type="other"
                data-lpignore="true"
                data-1p-ignore
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="editContactLanguage">{t('contactLanguage')}</Label>
              <TeamSelect id="editContactLanguage" value={newContactLanguage || 'default'} onValueChange={setNewContactLanguage} placeholder={t('contactLanguageDefault')}>
                  <SelectItem value="default">{t('contactLanguageDefault')}</SelectItem>
                  {SUPPORTED_LOCALES.map(code => (
                    <SelectItem key={code} value={code}>
                      {LOCALE_NAMES[code] || code}
                    </SelectItem>
                  ))}
              </TeamSelect>
              <p className="text-xs text-muted-foreground">{t('contactLanguageHint')}</p>
            </div>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">{tc('cancel')}</Button>
            </DialogClose>
            <Button onClick={handleEditContact} disabled={saving}>
              {saving ? tc('saving') : tc('saveChanges')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Modal */}
      <Dialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
        <DialogContent className={pop.dialog}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Trash2 className="w-5 h-5 text-destructive" />
              {t('confirmDeleteTitle')}
            </DialogTitle>
            <DialogDescription>
              {deleteTarget?.type === 'company'
                ? t('confirmDeleteCompany', { name: deleteTarget?.name ?? '' })
                : t('confirmDeleteContact', { name: deleteTarget?.name ?? '' })
              }
            </DialogDescription>
          </DialogHeader>
          {renderFormError(FORM_ERROR_BANNER_CLASS_NAME)}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="ghost">{tc('cancel')}</Button>
            </DialogClose>
            <Button variant="destructive" onClick={handleDelete} disabled={saving}>
              {saving ? tc('deleting') : tc('delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
