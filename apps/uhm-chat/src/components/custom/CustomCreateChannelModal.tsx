import { Search, X, Check, LockKeyhole } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CreateChannelModal, getUserDisplayName } from '@ermis-network/ermis-chat-react'
import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

type E2eeRecoveryPolicy = 'member_assisted' | 'self_owned_only'

const E2EE_RECOVERY_POLICY_OPTIONS: Array<{
  value: E2eeRecoveryPolicy
  label: string
  title: string
  description: string
}> = [
  {
    value: 'member_assisted',
    label: 'Standard',
    title: 'Standard recovery',
    description: 'members can help preserve encrypted history; only your PIN can unlock it.',
  },
  {
    value: 'self_owned_only',
    label: 'Strict',
    title: 'Strict recovery',
    description: 'history can only be recovered from archives created by your own devices; some history may be unavailable if all your devices were offline.',
  },
]

const CustomUserItemComponent = ({ user, selected, disabled, mode, onToggle, AvatarComponent }: any) => {
  const handleClick = () => {
    if (!disabled) onToggle(user)
  }

  const detail = user.email || user.phone || ''
  const displayName = getUserDisplayName(user, user.id)

  return (
    <div
      className={`flex items-center gap-3 p-3 rounded-lg cursor-pointer transition-colors ${selected ? 'bg-primary/5 dark:bg-primary/10' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800/50'} ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
      onClick={handleClick}
      role="option"
      aria-selected={selected}
    >
      <div className={`flex items-center justify-center shrink-0 w-5 h-5 border ${selected ? 'bg-primary border-primary text-primary-foreground' : 'border-zinc-300 dark:border-zinc-600'} ${mode === 'radio' ? 'rounded-full' : 'rounded-[4px]'}`}>
        {selected && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
      </div>

      <AvatarComponent image={user.avatar} name={displayName} size={36} />

      <div className="flex flex-col overflow-hidden">
        <span className="text-sm font-medium truncate text-zinc-900 dark:text-zinc-100">{displayName}</span>
        {detail && <span className="text-xs truncate text-zinc-500 dark:text-zinc-400">{detail}</span>}
      </div>
    </div>
  )
}

const CustomSearchInputComponent = ({ value, onChange, placeholder }: any) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1.5 mb-2">
      <div className="relative">
        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
        <Input
          type="text"
          placeholder={placeholder}
          value={value}
          onChange={onChange}
          autoFocus
          className="pl-9 h-10 bg-zinc-100 dark:bg-[#252336] border-none dark:border dark:border-[#3a3555] shadow-inner rounded-lg focus-visible:ring-1 focus-visible:ring-primary/50"
        />
      </div>
      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 px-1">
        {t('chat.create_channel_exact_search_hint', 'Enter exact email, phone or name to find strangers.')}
      </p>
    </div>
  )
}

const CustomSelectedBoxComponent = ({ users, onRemove, AvatarComponent }: any) => {
  if (!users || users.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-2 mb-4 p-2 bg-zinc-50 dark:bg-[#211f30]/50 rounded-lg border border-zinc-200 dark:border-[#3a3555] min-h-[48px] max-h-[120px] overflow-y-auto">
      {users.map((u: any) => {
        const displayName = getUserDisplayName(u, u.id)
        return (
        <div key={u.id} className="flex items-center gap-1.5 bg-white dark:bg-[#2a2640] border border-zinc-200 dark:border-[#3a3555] rounded-full pl-1 pr-2 py-1 shadow-sm">
          <AvatarComponent image={u.avatar} name={displayName} size={20} />
          <span className="text-xs font-medium truncate max-w-[100px]">{displayName}</span>
          <button
            type="button"
            className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors rounded-full hover:bg-zinc-100 dark:hover:bg-zinc-700 p-0.5 outline-none focus-visible:ring-2 focus-visible:ring-primary"
            onClick={() => onRemove(u.id)}
            title={`Remove ${displayName}`}
          >
            <X className="w-3 h-3" />
          </button>
        </div>
        )
      })}
    </div>
  )
}

const CustomTabsComponent = ({ activeTab, onTabChange, disabled, directTabLabel, groupTabLabel }: any) => {
  return (
    <Tabs value={activeTab} onValueChange={(val) => onTabChange(val as 'messaging' | 'team')} className="w-full">
      <TabsList className="relative flex w-full p-1 bg-muted">
        <div
          className="absolute left-1 top-1 bottom-1 w-[calc(50%-4px)] bg-background rounded-md shadow-sm transition-transform duration-300 ease-in-out"
          style={{
            transform: activeTab === 'team' ? 'translateX(100%)' : 'translateX(0)'
          }}
        />
        <TabsTrigger
          value="messaging"
          disabled={disabled}
          className="relative z-10 w-1/2 data-[state=active]:bg-transparent data-[state=active]:shadow-none"
        >
          {directTabLabel}
        </TabsTrigger>
        <TabsTrigger
          value="team"
          disabled={disabled}
          className="relative z-10 w-1/2 data-[state=active]:bg-transparent data-[state=active]:shadow-none"
        >
          {groupTabLabel}
        </TabsTrigger>
      </TabsList>
    </Tabs>
  )
}

const CustomFooterComponent = ({
  tab, step, onCancel, onNext, onBack, onCreate, isCreating, isValid, hasExistingDirectChannel,
  cancelButtonLabel, createButtonLabel, creatingButtonLabel, messageButtonLabel,
  nextButtonLabel, backButtonLabel
}: any) => {
  if (tab === 'messaging') {
    return (
      <div className="flex items-center justify-end gap-2 pt-4 w-full">
        <Button variant="outline" onClick={onCancel} disabled={isCreating}>{cancelButtonLabel}</Button>
        <Button onClick={onCreate} disabled={isCreating || !isValid}>
          {isCreating ? creatingButtonLabel : (hasExistingDirectChannel ? messageButtonLabel : createButtonLabel)}
        </Button>
      </div>
    )
  }

  if (tab === 'team' && step === 1) {
    return (
      <div className="flex items-center justify-end gap-2 pt-4 w-full">
        <Button variant="outline" onClick={onCancel} disabled={isCreating}>{cancelButtonLabel}</Button>
        <Button onClick={onNext} disabled={isCreating || !isValid}>{nextButtonLabel}</Button>
      </div>
    )
  }

  if (tab === 'team' && step === 2) {
    return (
      <div className="flex items-center justify-end gap-2 pt-4 w-full">
        <Button variant="outline" onClick={onBack} disabled={isCreating}>{backButtonLabel}</Button>
        <Button onClick={onCreate} disabled={isCreating || !isValid}>
          {isCreating ? creatingButtonLabel : createButtonLabel}
        </Button>
      </div>
    )
  }

  return null
}

const CustomGroupFieldsComponent = ({
  name, onNameChange, description, onDescriptionChange, isPublic, onPublicChange, disabled,
  groupNameLabel, groupNamePlaceholder, groupDescriptionLabel, groupDescriptionPlaceholder, groupPublicLabel,
  e2eeEnabled, onE2eeChange, e2eeLabel, e2eeDescription, e2eeDisabled, E2eeToggleComponent = E2eeToggle
}: any) => {
  return (
    <div className="space-y-4 mb-4">
      <div className="space-y-2">
        <Label htmlFor="group-name">{groupNameLabel} <span className="text-red-500">*</span></Label>
        <Input
          id="group-name"
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder={groupNamePlaceholder}
          disabled={disabled}
          maxLength={100}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="group-desc">{groupDescriptionLabel}</Label>
        <textarea
          id="group-desc"
          value={description}
          onChange={(e) => onDescriptionChange(e.target.value)}
          placeholder={groupDescriptionPlaceholder}
          disabled={disabled}
          maxLength={500}
          rows={3}
          className="flex min-h-[80px] w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50 disabled:cursor-not-allowed disabled:opacity-50 resize-none dark:bg-[#1a1828] dark:border-[#3a3555] dark:placeholder:text-zinc-500"
        />
      </div>
      <div className="flex items-center justify-between py-2">
        <Label className="text-sm font-medium cursor-pointer" onClick={() => !disabled && onPublicChange(!isPublic)}>{groupPublicLabel}</Label>
        <button
          type="button"
          role="switch"
          aria-checked={isPublic}
          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 ${isPublic ? 'bg-primary' : 'bg-zinc-200 dark:bg-[#3a3555]'}`}
          onClick={() => onPublicChange(!isPublic)}
          disabled={disabled}
        >
          <span className={`pointer-events-none block h-4 w-4 rounded-full bg-white shadow-sm ring-0 transition-transform ${isPublic ? 'translate-x-4' : 'translate-x-0'}`} />
        </button>
      </div>
      <E2eeToggleComponent
        enabled={Boolean(e2eeEnabled)}
        onChange={(enabled: boolean) => onE2eeChange?.(enabled)}
        disabled={disabled || e2eeDisabled}
        label={e2eeLabel}
        description={e2eeDescription}
      />
    </div>
  )
}

const E2eeToggle = ({ enabled, onChange, disabled, label, description }: any) => (
  <div className="flex items-center justify-between gap-4 rounded-lg border border-zinc-200 dark:border-[#3a3555] bg-zinc-50/60 dark:bg-[#211f30]/60 px-3 py-3">
    <div className="min-w-0">
      <div className="flex items-center gap-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
        <LockKeyhole className="w-4 h-4 text-emerald-600 dark:text-emerald-300" />
        <span>{label}</span>
      </div>
      {description && <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">{description}</p>}
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 ${enabled ? 'bg-emerald-500' : 'bg-zinc-200 dark:bg-[#3a3555]'}`}
      onClick={() => onChange(!enabled)}
      disabled={disabled}
    >
      <span className={`pointer-events-none block h-4 w-4 rounded-full bg-white shadow-sm ring-0 transition-transform ${enabled ? 'translate-x-4' : 'translate-x-0'}`} />
    </button>
  </div>
)

const E2eeRecoveryPolicyContext = createContext<{
  policy: E2eeRecoveryPolicy
  setPolicy: (policy: E2eeRecoveryPolicy) => void
}>({
  policy: 'member_assisted',
  setPolicy: () => {},
})

const E2eeToggleWithRecoveryPolicy = ({ enabled, onChange, disabled, label, description }: any) => {
  const { policy: e2eeRecoveryPolicy, setPolicy: setE2eeRecoveryPolicy } = useContext(E2eeRecoveryPolicyContext)
  return (
    <div className="space-y-3">
      <E2eeToggle
        enabled={enabled}
        onChange={onChange}
        disabled={disabled}
        label={label}
        description={description}
      />
      {enabled && (
        <div
          role="radiogroup"
          aria-label="Encrypted history recovery"
          className="rounded-lg border border-zinc-200 bg-zinc-50/70 px-3 py-2 dark:border-[#3a3555] dark:bg-[#1f1d2d]"
        >
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              Recovery
            </span>
            <div className="ml-auto inline-flex rounded-full bg-zinc-200/70 p-0.5 dark:bg-[#2a2640]">
              {E2EE_RECOVERY_POLICY_OPTIONS.map((option) => {
                const selected = e2eeRecoveryPolicy === option.value
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={disabled}
                    onClick={() => setE2eeRecoveryPolicy(option.value)}
                    className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                      selected
                        ? 'bg-white text-emerald-700 shadow-sm dark:bg-[#3a3555] dark:text-emerald-300'
                        : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100'
                    }`}
                  >
                    {option.label}
                  </button>
                )
              })}
            </div>
          </div>
          {(() => {
            const selectedOption = E2EE_RECOVERY_POLICY_OPTIONS.find((option) => option.value === e2eeRecoveryPolicy) || E2EE_RECOVERY_POLICY_OPTIONS[0]
            return (
              <p className="mt-2 text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">
                <span className="font-medium text-zinc-700 dark:text-zinc-200">{selectedOption.title}: </span>
                {selectedOption.description}
              </p>
            )
          })()}
        </div>
      )}
    </div>
  )
}

const GroupFieldsWithRecoveryPolicy = (props: any) => (
  <CustomGroupFieldsComponent
    {...props}
    E2eeToggleComponent={E2eeToggleWithRecoveryPolicy}
  />
)

export function CustomCreateChannelModal({ isOpen, onClose }: { isOpen: boolean, onClose: () => void }) {
  const { t } = useTranslation()
  const [e2eeRecoveryPolicy, setE2eeRecoveryPolicy] = useState<E2eeRecoveryPolicy>('member_assisted')

  useEffect(() => {
    if (!isOpen) {
      setE2eeRecoveryPolicy('member_assisted')
    }
  }, [isOpen])

  const recoveryPolicyContextValue = useMemo(
    () => ({ policy: e2eeRecoveryPolicy, setPolicy: setE2eeRecoveryPolicy }),
    [e2eeRecoveryPolicy],
  )

  return (
    <E2eeRecoveryPolicyContext.Provider value={recoveryPolicyContextValue}>
    <CreateChannelModal
      isOpen={isOpen}
      onClose={onClose}
      title={t('chat.create_channel_title', 'New Message')}
      directTabLabel={t('chat.create_channel_direct', 'Direct')}
      groupTabLabel={t('chat.create_channel_group', 'Group')}
      groupNameLabel={t('chat.create_channel_group_name', 'Channel Name')}
      groupNamePlaceholder={t('chat.create_channel_group_name_placeholder', 'Enter channel name (required)')}
      groupDescriptionLabel={t('chat.create_channel_group_desc', 'Description')}
      groupDescriptionPlaceholder={t('chat.create_channel_group_desc_placeholder', 'Optional description')}
      groupPublicLabel={t('chat.create_channel_group_public', 'Public Channel')}
      userSearchPlaceholder={t('chat.create_channel_search_friends', 'Search friends...')}
      cancelButtonLabel={t('chat.create_channel_cancel', 'Cancel')}
      createButtonLabel={t('chat.create_channel_create', 'Create')}
      creatingButtonLabel={t('chat.create_channel_creating', 'Creating...')}
      messageButtonLabel={t('chat.create_channel_message', 'Message')}
      nextButtonLabel={t('chat.create_channel_next', 'Next')}
      backButtonLabel={t('chat.create_channel_back', 'Back')}
      emptyStateLabel={t('chat.create_channel_empty_friends', 'No friends found')}
      e2eeLabel={t('e2ee.toggle_label', 'End-to-end encrypted')}
      e2eeDescription={t('e2ee.toggle_description', 'Messages and attachments are encrypted for channel members.')}
      e2eeUnavailableLabel={t('e2ee.unavailable', 'E2EE is unavailable until encryption is initialized.')}
      missingKeyPackagesLabel={t('e2ee.missing_key_packages', "Cannot create encrypted channel. These members haven't activated end-to-end encryption yet: {{names}}. Ask them to sign in once on an updated app, or remove them to continue.")}
      recipientRecoveryRequiredLabel={t('e2ee.recipient_recovery_required', 'A selected member must open the app to refresh their encryption keys before joining an encrypted channel.')}
      e2eeRecoveryPolicy={e2eeRecoveryPolicy}
      TabsComponent={CustomTabsComponent}
      FooterComponent={CustomFooterComponent}
      GroupFieldsComponent={GroupFieldsWithRecoveryPolicy}
      E2eeToggleComponent={E2eeToggleWithRecoveryPolicy}
      SearchInputComponent={CustomSearchInputComponent}
      SelectedBoxComponent={CustomSelectedBoxComponent}
      UserItemComponent={CustomUserItemComponent}
    />
    </E2eeRecoveryPolicyContext.Provider>
  )
}
