import { useEffect, useState } from 'react'
import { Check, Copy, Edit3, FolderOpen, Mail, RefreshCw, Save, Sparkles, Trash2 } from 'lucide-react'
import { get, send, type EmailCase, type EmailDraft, type Workspace } from './api'
import { Badge, Dialog, Empty, IconAction, Panel, dateTime, useActions } from './ui'
import { useWorkspace } from './workspace'

const caseOptions: { value: '' | EmailCase; label: string }[] = [
  { value: '', label: 'Auto-detect from compliance matrix' },
  { value: 'requirements_fulfilled', label: 'Case 1: Requirements Fulfilled' },
  { value: 'partially_fulfilled', label: 'Case 2: Partially Fulfilled Requirements' },
  { value: 'missing_requirements', label: 'Case 3: Missing Requirements' },
  { value: 'clarification_needed', label: 'Case 4: Clarification Needed' },
]

export function EmailEditorDialog({
  workspace,
  initialDraft,
  autoGenerate = false,
  close,
  saved,
}: {
  workspace: Workspace
  initialDraft?: EmailDraft | null
  autoGenerate?: boolean
  close: () => void
  saved?: () => void | Promise<void>
}) {
  const { run, pending } = useActions()
  const [draftId, setDraftId] = useState<string | undefined>(initialDraft?.id)
  const [recipient, setRecipient] = useState(initialDraft?.recipient ?? workspace.contact_email ?? '')
  const [subject, setSubject] = useState(initialDraft?.subject ?? '')
  const [body, setBody] = useState(initialDraft?.body ?? '')
  const [situationCase, setSituationCase] = useState<string>(initialDraft?.situation_case ?? '')
  const [situationLabel, setSituationLabel] = useState<string>(initialDraft?.situation_label ?? '')
  const [missingInfo, setMissingInfo] = useState<string[]>(initialDraft?.missing_info ?? [])
  const [modelName, setModelName] = useState<string>(initialDraft?.model ?? '')
  const [caseOverride, setCaseOverride] = useState<'' | EmailCase>('')
  const [editing, setEditing] = useState<boolean>(!initialDraft)
  const [copied, setCopied] = useState(false)
  const [savedDrafts, setSavedDrafts] = useState<EmailDraft[]>([])
  const [dirty, setDirty] = useState(false)

  const base = `/api/workspaces/${workspace.id}`

  const loadDrafts = async () => {
    try {
      const rows = await get<EmailDraft[]>(`${base}/emails`)
      setSavedDrafts(rows)
    } catch {
      /* Ignore background list refresh errors while editing */
    }
  }

  useEffect(() => {
    void loadDrafts()
  }, [workspace.id])

  const applyGenerated = (res: EmailDraft) => {
    setRecipient(res.recipient || workspace.contact_email || '')
    setSubject(res.subject)
    setBody(res.body)
    setSituationCase(res.situation_case)
    setSituationLabel(res.situation_label)
    setMissingInfo(res.missing_info ?? [])
    setModelName(res.model)
    setEditing(true)
    setDirty(true)
  }

  const handleGenerate = (isRegenerate: boolean) => {
    void run(
      isRegenerate ? 'Regenerating email draft with Ollama…' : 'Generating email draft with Ollama…',
      () => send<EmailDraft>(`${base}/emails/generate`, caseOverride ? { case_override: caseOverride } : {}),
      applyGenerated,
      isRegenerate ? 'Email draft regenerated. Review and save when ready.' : 'Email draft generated. Review and save when ready.',
    )
  }

  useEffect(() => {
    if (autoGenerate && !initialDraft && !subject && !body) {
      handleGenerate(false)
    }
  }, [autoGenerate])

  const handleSave = () => {
    if (!subject.trim() || !body.trim()) return
    const payload = {
      recipient: recipient.trim(),
      subject: subject.trim(),
      body: body.trim(),
      situation_case: situationCase || 'missing_requirements',
      situation_label: situationLabel || 'Email Draft',
      missing_info: missingInfo,
      model: modelName,
    }
    if (draftId) {
      void run(
        'Saving email draft…',
        () => send<EmailDraft>(`${base}/emails/${draftId}`, payload, 'PATCH'),
        async (res) => {
          setDraftId(res.id)
          setDirty(false)
          setEditing(false)
          await loadDrafts()
          await saved?.()
        },
        'Email draft updated.',
      )
    } else {
      void run(
        'Saving email draft…',
        () => send<EmailDraft>(`${base}/emails`, payload, 'POST'),
        async (res) => {
          setDraftId(res.id)
          setDirty(false)
          setEditing(false)
          await loadDrafts()
          await saved?.()
        },
        'Email draft saved to SQLite.',
      )
    }
  }

  const handleCopy = async () => {
    const formatted = `To: ${recipient || '[Recipient]'}\nSubject: ${subject}\n\n${body}`
    await navigator.clipboard.writeText(formatted)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
  }

  const openSavedDraft = (item: EmailDraft) => {
    setDraftId(item.id)
    setRecipient(item.recipient)
    setSubject(item.subject)
    setBody(item.body)
    setSituationCase(item.situation_case)
    setSituationLabel(item.situation_label)
    setMissingInfo(item.missing_info ?? [])
    setModelName(item.model)
    setEditing(false)
    setDirty(false)
  }

  return <Dialog title={`Email Draft Editor · ${workspace.title}`} onClose={close} wide>
    <div className="stack" style={{ gap: 14 }}>
      <div className="item-head" style={{ flexWrap: 'wrap' }}>
        <div>
          <p className="meta">
            <strong>{workspace.customer || 'Company unspecified'}</strong>
            {workspace.reference_number ? ` · Ref: ${workspace.reference_number}` : ''}
            {workspace.due_date ? ` · Deadline: ${workspace.due_date}` : ''}
          </p>
          <div className="badges" style={{ marginTop: 6 }}>
            <Badge value={workspace.event_type} />
            {situationCase && <Badge value={situationCase} />}
            {situationLabel && <span className="meta">{situationLabel}</span>}
            {draftId && <span className="meta">{dirty ? 'Unsaved edits' : 'Saved draft'}</span>}
          </div>
        </div>
        <label className="field" style={{ minWidth: 240 }}>
          <span>Scenario Mode</span>
          <select value={caseOverride} disabled={Boolean(pending)} onChange={(e) => setCaseOverride(e.target.value as '' | EmailCase)}>
            {caseOptions.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
          </select>
        </label>
      </div>

      {missingInfo.length > 0 && <div className="warning-copy source-text" style={{ marginTop: 0 }}>
        <strong>Items to review or fill in before sending:</strong>
        <ul className="plain-list">
          {missingInfo.map((note, idx) => <li key={idx}>{note}</li>)}
        </ul>
      </div>}

      <div className="button-row" style={{ marginTop: 0 }}>
        <button type="button" className="button primary small" disabled={Boolean(pending)} onClick={() => handleGenerate(false)}>
          <Sparkles size={15} /> Generate Email
        </button>
        <button type="button" className="button secondary small" disabled={Boolean(pending)} onClick={() => handleGenerate(true)}>
          <RefreshCw size={15} /> Regenerate Email
        </button>
        <button type="button" className="button secondary small" disabled={Boolean(pending)} onClick={() => setEditing((v) => !v)}>
          <Edit3 size={15} /> {editing ? 'Lock Preview' : 'Edit Email'}
        </button>
        <button type="button" className="button secondary small" disabled={!subject && !body} onClick={() => void handleCopy()}>
          {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? 'Copied!' : 'Copy Email'}
        </button>
        <button type="button" className="button primary small" disabled={Boolean(pending) || !subject.trim() || !body.trim()} onClick={handleSave}>
          <Save size={15} /> Save Draft
        </button>
      </div>

      <div className="form-grid">
        <label className="field wide-field">
          <span>Recipient</span>
          <input
            type="text"
            value={recipient}
            readOnly={!editing}
            placeholder="customer-contact@company.com"
            onChange={(e) => { setRecipient(e.target.value); setDirty(true) }}
          />
        </label>
        <label className="field wide-field">
          <span>Subject</span>
          <input
            type="text"
            value={subject}
            readOnly={!editing}
            placeholder="Click Generate Email or enter subject"
            onChange={(e) => { setSubject(e.target.value); setDirty(true) }}
          />
        </label>
        <label className="field wide-field">
          <span>Email Body</span>
          <textarea
            value={body}
            readOnly={!editing}
            rows={13}
            style={{ minHeight: 260, fontFamily: 'inherit', lineHeight: 1.55 }}
            placeholder="Click Generate Email to create an intelligent, factual email draft based on this workspace's documents and compliance matrix."
            onChange={(e) => { setBody(e.target.value); setDirty(true) }}
          />
        </label>
      </div>

      <p className="meta">Drafts are saved locally for manual review and copying. Emails are never sent automatically.</p>

      {savedDrafts.length > 0 && <details className="details" open={savedDrafts.length > 1}>
        <summary>Saved drafts for this workspace ({savedDrafts.length})</summary>
        <div className="record-list" style={{ marginTop: 8 }}>
          {savedDrafts.map((item) => <div className="record" key={item.id}>
            <div className="item-head">
              <div>
                <strong>{item.subject}</strong>
                <p className="meta">{item.recipient || 'No recipient'} · {item.situation_label || item.situation_case} · {dateTime(item.updated_at || item.created_at)}</p>
              </div>
              <div className="button-row" style={{ marginTop: 0 }}>
                <button type="button" className="button secondary small" onClick={() => openSavedDraft(item)}>
                  <FolderOpen size={14} /> {item.id === draftId ? 'Opened' : 'Open & Edit'}
                </button>
              </div>
            </div>
          </div>)}
        </div>
      </details>}
    </div>
  </Dialog>
}

export function EmailsPage() {
  const { workspace, emailDrafts, reload } = useWorkspace()
  const { run, pending } = useActions()
  const [editor, setEditor] = useState<{ draft?: EmailDraft | null; autoGenerate?: boolean } | null>(null)

  return <div className="stack">
    <Panel
      title="Email drafts"
      subtitle="Generate factual, scenario-aware emails from your extracted requirements and compliance matrix. Edit, copy, and save drafts without sending automatically."
      action={<button className="button primary" disabled={Boolean(pending)} onClick={() => setEditor({ draft: null, autoGenerate: true })}>
        <Sparkles size={16} /> Generate Email
      </button>}
    >
      {emailDrafts.length > 0 ? <div className="record-list">
        {emailDrafts.map((item) => <article className="record" key={item.id}>
          <div className="item-head">
            <div>
              <h3>{item.subject}</h3>
              <p className="meta">To: {item.recipient || 'Not specified'} · {dateTime(item.updated_at || item.created_at)}</p>
            </div>
            <div className="badges">
              <Badge value={item.situation_case} />
              {item.situation_label && <span className="meta">{item.situation_label}</span>}
            </div>
          </div>
          <p className="truncate-copy">{item.body}</p>
          <div className="button-row">
            <button className="button secondary small" disabled={Boolean(pending)} onClick={() => setEditor({ draft: item, autoGenerate: false })}>
              <Edit3 size={15} /> Reopen & Edit
            </button>
            <IconAction
              icon={Trash2}
              label="Delete draft"
              tone="danger"
              disabled={Boolean(pending)}
              onClick={() => void run('Deleting email draft…', () => send(`/api/workspaces/${workspace.id}/emails/${item.id}`, undefined, 'DELETE'), reload, 'Email draft deleted.')}
            />
          </div>
        </article>)}
      </div> : <Empty title="No email drafts yet" icon={<Mail size={24} />}>
        Click <strong>Generate Email</strong> to draft a tailored message based on this workspace's compliance status, missing info, or clarification needs.
      </Empty>}
    </Panel>
    {editor && <EmailEditorDialog
      workspace={workspace}
      initialDraft={editor.draft}
      autoGenerate={editor.autoGenerate}
      close={() => setEditor(null)}
      saved={reload}
    />}
  </div>
}
