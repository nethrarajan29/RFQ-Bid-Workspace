import { useEffect, useState } from 'react'
import { CheckCircle2, ClipboardCheck, Eye, FilePenLine, HelpCircle, ListFilter, Plus, Save, Search, Sparkles, Trash2 } from 'lucide-react'
import { categories, complianceStatuses, dispositions, factTypes, mandatory, priorities, reviews, type ComplianceItem, type ComplianceStatus, type Draft, type Issue, type Requirement } from './api'
import { Badge, Dialog, Empty, Form, IconAction, Panel, dateTime, human, useActions } from './ui'
import { Cite, NoRecords, useExtractionRuns, useSave, useWorkspace } from './workspace'

function requirementCopy(item: Requirement) {
  const normalized = item.normalization_status === 'normalized' ? item.normalized_requirement : undefined
  const text = item.compliance_explanation?.text ?? (normalized !== item.statement ? normalized : undefined)
  const note = item.compliance_explanation?.note ?? item.contextual_interpretation?.note
  const authored = !item.model || item.human_edited_statement
  const shortSource = item.statement.length <= 145 && !/[|\r\n]/.test(item.statement)
  return { text: text || (authored || shortSource ? item.statement : undefined), note }
}

function isChecklistRequirement(item: Requirement) {
  return item.active && item.checklist_status !== 'contextual' && item.review !== 'rejected'
}

export function CompliancePage() {
  const { requirements, complianceMatrix, docName, source, documents, workspace } = useWorkspace()
  const { runs } = useExtractionRuns()
  const { pending } = useActions()
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('all')
  const [category, setCategory] = useState('all')
  const [view, setView] = useState<'matrix' | 'checklist' | 'register'>('matrix')
  const [includeSuperseded, setIncludeSuperseded] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [editing, setEditing] = useState<string>()
  const [analyzing, setAnalyzing] = useState(false)
  const save = useSave()
  const eligible = selected.filter((id) => requirements.some((item) => item.id === id && item.active && item.review !== 'rejected'))
  const editingItem = requirements.find((item) => item.id === editing)
  const documentOrder = new Map(documents.map((doc, index) => [doc.id, index]))
  const activeDocuments = new Set(documents.filter((doc) => doc.active).map((doc) => doc.id))
  const latestRuns = new Map(runs.map((run) => [run.document_id, run]))
  const currentRuns = [...latestRuns.values()].filter((run) => activeDocuments.has(run.document_id))
  const unresolved = currentRuns.flatMap((run) => (run.needs_review ?? []).map((item) => ({ ...item, document_id: run.document_id })))
  const unfinished = currentRuns.filter((run) => ['failed', 'interrupted'].includes(run.status) ||
    run.failed_batches.length > 0 || run.rejected.length > 0 || run.visual_review?.some((item) => item.review))
  const requirementCount = requirements.filter(isChecklistRequirement).length
  const shown = requirements.filter((item) => (view === 'register' ? includeSuperseded || item.active : isChecklistRequirement(item)) &&
    (status === 'all' || status === item.review) && (category === 'all' || category === item.category) &&
    [item.id, requirementCopy(item).text ?? '', requirementCopy(item).note ?? '', item.statement, item.owner, docName(item.document_id)].some((text) => text.toLowerCase().includes(query.trim().toLowerCase())))
    .sort((a, b) => (documentOrder.get(a.document_id) ?? 0) - (documentOrder.get(b.document_id) ?? 0) ||
      Number(a.source_segment ?? Infinity) - Number(b.source_segment ?? Infinity))
  return <div className="stack">
    <Panel title={view === 'matrix' ? 'Automatic Compliance Matrix' : view === 'checklist' ? 'Actionable checklist' : 'Detailed requirement register'} subtitle={view === 'matrix' ? `${complianceMatrix.summary.total} matrix ${complianceMatrix.summary.total === 1 ? 'requirement' : 'requirements'}` : `${requirementCount} active ${requirementCount === 1 ? 'requirement' : 'requirements'}`} action={<div className="button-row">
      <button className={view === 'matrix' ? 'button primary small' : 'button secondary small'} aria-pressed={view === 'matrix'} onClick={() => setView('matrix')}>Compliance Matrix</button>
      <button className={view === 'checklist' ? 'button primary small' : 'button secondary small'} aria-pressed={view === 'checklist'} onClick={() => setView('checklist')}>Actionable checklist</button>
      <button className={view === 'register' ? 'button primary small' : 'button secondary small'} aria-pressed={view === 'register'} onClick={() => setView('register')}>Full register</button>
    </div>}>
      {view === 'matrix' ? <ComplianceMatrixEditor /> : requirements.length > 0 ? <>
        <div className="filters"><label className="filter-search"><Search size={17} /><input type="search" placeholder="Search requirements" aria-label="Search requirements" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
          <select aria-label="Filter by review" value={status} onChange={(e) => setStatus(e.target.value)}><option value="all">All review states</option>{reviews.map((value) => <option key={value} value={value}>{human(value)}</option>)}</select>
          <select aria-label="Filter by category" value={category} onChange={(e) => setCategory(e.target.value)}><option value="all">All categories</option>{categories.map((value) => <option key={value} value={value}>{human(value)}</option>)}</select>
          {view === 'register' && <label className="check"><input type="checkbox" checked={includeSuperseded} onChange={(e) => setIncludeSuperseded(e.target.checked)} /> Include superseded</label>}
        </div>
        <div className="selection-bar"><span>{shown.length} shown · {eligible.length} selected</span><div className="button-row">{eligible.length > 0 && <button className="button quiet small" onClick={() => setSelected([])}>Clear selection</button>}
          <button className="button secondary small" disabled={Boolean(pending) || eligible.length < 2} onClick={() => setAnalyzing(true)}><Sparkles size={16} /> Analyze selected</button>
        </div></div>
        {shown.length > 0 ? <div className="table-scroll"><table><thead><tr><th scope="col"><span className="sr-only">Select</span></th><th scope="col">Requirement and source</th><th scope="col">Category</th><th scope="col">Mandatory</th><th scope="col">Review / disposition</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead><tbody>
          {shown.map((item) => {
            const { text, note } = requirementCopy(item)
            const citation = item.evidence[0]
            return <tr key={item.id}>
            <td><input type="checkbox" aria-label={`Select ${text || `${docName(item.document_id)} · ${citation?.locator ?? item.id}`}`} checked={eligible.includes(item.id)} disabled={!item.active || item.review === 'rejected' || (eligible.length >= 30 && !eligible.includes(item.id))} onChange={(e) => setSelected(e.target.checked ? [...eligible, item.id] : eligible.filter((id) => id !== item.id))} /></td>
            <td className="statement-cell"><strong>{text || 'Plain-language explanation unavailable'}</strong>
              {note && <p>{note}</p>}
              <p className="meta">{human(item.type)} · {docName(item.document_id)}</p>{item.checklist_status === 'needs_review' && <Badge value="needs_review" />}
              <div className="button-row">
                {citation && <button className="text-button" onClick={() => source(citation)}>Source evidence · {citation.locator}</button>}
                {!text && item.active && item.review !== 'rejected' && <button className="text-button" disabled={Boolean(pending)} onClick={() => void save(`/requirements/${item.id}/explain`, undefined, 'Explaining requirement…', 'Plain-language explanation saved.')}>Explain requirement</button>}
              </div>
            </td>
            <td>{human(item.category)}</td><td>{human(item.mandatory)}</td><td><Badge value={item.active ? item.review : 'superseded'} /><p className="meta">{human(item.disposition)}</p></td>
            <td><IconAction icon={item.active ? ClipboardCheck : Eye} label={item.active ? 'Review' : 'View'} onClick={() => setEditing(item.id)} /></td>
          </tr>})}
        </tbody></table></div> : <Empty title="No matching requirements" icon={<ListFilter size={22} />}>Adjust the search or review filters.</Empty>}
      </> : <Empty title="No requirements yet" icon={<ClipboardCheck size={24} />}>Extract requirements from a bid file or add a requirement from its source blocks in Documents.</Empty>}
    </Panel>
    {(unresolved.length > 0 || unfinished.length > 0) && <Panel title="Needs review"><ul className="result-list">
      {unfinished.map((run) => <li key={run.id}><a className="text-button" href={'#/' + workspace.id + '/documents'}>{docName(run.document_id)} · Extraction run details</a></li>)}
      {unresolved.map((item, index) => <li key={index}>
        <button className="text-button" onClick={() => source({ block_id: item.block_id })}>{docName(item.document_id)} · {item.locator}</button>
        <p className="meta">{human(item.reason)}</p></li>)}
    </ul></Panel>}
    <Issues />
    {editingItem && <RequirementReview key={`${editingItem.id}-${editingItem.revision}`} item={editingItem} close={() => setEditing(undefined)} />}
    {analyzing && <Dialog title="Analyze selected requirements" onClose={() => setAnalyzing(false)}>
      <p className="muted">The selected AI model will compare {eligible.length} requirements for conflicts, ambiguities and clarification needs.</p>
      <Form fields={[]} submit="Run issue analysis" onSubmit={() => void save<{ issues: Issue[]; rejected: number }>('/issues/analyze', { requirement_ids: eligible }, 'Analyzing selected requirements…', (result) => `${result.issues.length} issues saved · ${result.rejected} outputs rejected by evidence validation.`, () => { setAnalyzing(false); setSelected([]) })} />
    </Dialog>}
  </div>
}

function ComplianceMatrixEditor() {
  const { complianceMatrix, documents, workspace } = useWorkspace()
  const { pending } = useActions()
  const save = useSave()
  const [rows, setRows] = useState<ComplianceItem[]>(complianceMatrix.items)
  const [deletedIds, setDeletedIds] = useState<string[]>([])
  const [dirty, setDirty] = useState(false)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<string>('all')

  useEffect(() => {
    setRows(complianceMatrix.items)
    setDeletedIds([])
    setDirty(false)
  }, [complianceMatrix])

  const counts = {
    compliant: rows.filter((r) => r.status === 'Compliant').length,
    partial: rows.filter((r) => r.status === 'Partially Compliant').length,
    nonCompliant: rows.filter((r) => r.status === 'Non-Compliant').length,
    pending: rows.filter((r) => r.status === 'Clarification Required' || r.status === 'Not Evaluated').length,
  }

  const hasBidDocs = documents.some((d) => d.active && d.role !== 'knowledge' && d.block_count > 0)

  const updateRow = (id: string, patch: Partial<ComplianceItem>) => {
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)))
    setDirty(true)
  }

  const addManualRow = () => {
    const nextNum = rows.length + 1
    const newRow: ComplianceItem = {
      id: `new-${Date.now()}-${nextNum}`,
      req_code: `REQ-${String(nextNum).padStart(3, '0')}`,
      document_id: '',
      document_name: 'Manual entry',
      category: 'Important',
      customer_requirement: '',
      company_response: '',
      status: 'Not Evaluated',
      suggested_status: 'Not Evaluated',
      remarks: '',
    }
    setRows((prev) => [...prev, newRow])
    setDirty(true)
  }

  const removeRow = (id: string) => {
    setRows((prev) => prev.filter((row) => row.id !== id))
    if (!id.startsWith('new-')) {
      setDeletedIds((prev) => [...prev, id])
    }
    setDirty(true)
  }

  const handleSaveMatrix = () => {
    const valid = rows.filter((r) => r.customer_requirement.trim().length > 0)
    const payload = {
      items: valid.map((r, idx) => ({
        id: r.id.startsWith('new-') ? null : r.id,
        req_code: `REQ-${String(idx + 1).padStart(3, '0')}`,
        document_id: r.document_id,
        document_name: r.document_name,
        category: r.category,
        customer_requirement: r.customer_requirement.trim(),
        company_response: r.company_response,
        status: r.status,
        suggested_status: r.suggested_status || r.status,
        remarks: r.remarks,
      })),
      deleted_ids: deletedIds,
    }
    void save('/compliance-matrix/save', payload, 'Saving compliance matrix…', 'Compliance matrix saved to SQLite.')
  }

  const shown = rows.filter((row) => {
    if (statusFilter !== 'all' && row.status !== statusFilter) return false
    const q = query.trim().toLowerCase()
    if (!q) return true
    return [row.req_code, row.category, row.customer_requirement, row.company_response, row.remarks, row.status].some((v) =>
      v.toLowerCase().includes(q),
    )
  })

  return <div className="stack">
    <div className="metrics">
      <div className="metric"><span className="metric-icon teal"><CheckCircle2 size={20} /></span><div><strong>{counts.compliant}</strong><span>Compliant</span></div></div>
      <div className="metric"><span className="metric-icon amber"><HelpCircle size={20} /></span><div><strong>{counts.partial}</strong><span>Partially Compliant</span></div></div>
      <div className="metric"><span className="metric-icon"><ClipboardCheck size={20} /></span><div><strong>{counts.nonCompliant}</strong><span>Non-Compliant</span></div></div>
      <div className="metric"><span className="metric-icon blue"><FilePenLine size={20} /></span><div><strong>{counts.pending}</strong><span>Pending / Clarification</span></div></div>
    </div>

    <div className="filters" style={{ justifyContent: 'space-between' }}>
      <div className="filters" style={{ marginBottom: 0 }}>
        <label className="filter-search">
          <Search size={17} />
          <input type="search" placeholder="Search matrix rows" aria-label="Search compliance matrix" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <select aria-label="Filter by compliance status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All statuses</option>
          {complianceStatuses.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>
      <div className="button-row" style={{ marginTop: 0 }}>
        <button
          type="button"
          className="button secondary small"
          disabled={!hasBidDocs || Boolean(pending)}
          onClick={() => void save('/compliance-matrix/generate', { overwrite: false }, 'Generating compliance matrix with Ollama…', 'Compliance matrix updated from document requirements.')}
        >
          <Sparkles size={15} /> {rows.length ? 'Refresh from Documents' : 'Generate Matrix with AI'}
        </button>
        <button type="button" className="button secondary small" disabled={Boolean(pending)} onClick={addManualRow}>
          <Plus size={15} /> Add Row
        </button>
        <button type="button" className="button primary small" disabled={Boolean(pending) || (!dirty && rows.length === 0)} onClick={handleSaveMatrix}>
          <Save size={15} /> {dirty ? 'Save Compliance Matrix *' : 'Save Compliance Matrix'}
        </button>
      </div>
    </div>

    <p className="meta">
      AI suggests initial statuses conservatively (marking missing company evidence as <strong>Not Evaluated</strong> or <strong>Clarification Required</strong>). Edit Company Response, Status, and Remarks below and click <strong>Save Compliance Matrix</strong>.
    </p>

    {shown.length > 0 ? <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">Requirement ID</th>
            <th scope="col">Customer Requirement</th>
            <th scope="col">Company Response</th>
            <th scope="col">Status</th>
            <th scope="col">Remarks</th>
            <th scope="col"><span className="sr-only">Delete</span></th>
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => <tr key={row.id}>
            <td style={{ whiteSpace: 'nowrap' }}>
              <strong>{row.req_code}</strong>
              <p className="meta">{row.category}</p>
            </td>
            <td style={{ minWidth: 240 }}>
              {row.id.startsWith('new-') ? (
                <textarea
                  className="matrix-input"
                  rows={2}
                  value={row.customer_requirement}
                  placeholder="Enter customer requirement…"
                  onChange={(e) => updateRow(row.id, { customer_requirement: e.target.value })}
                />
              ) : (
                <>
                  <div>{row.customer_requirement}</div>
                  {row.document_name && <p className="meta">{row.document_name}</p>}
                </>
              )}
            </td>
            <td style={{ minWidth: 230 }}>
              <textarea
                className="matrix-input"
                rows={3}
                value={row.company_response}
                placeholder="Enter supporting company response…"
                onChange={(e) => updateRow(row.id, { company_response: e.target.value })}
              />
            </td>
            <td style={{ minWidth: 185 }}>
              <select
                className="matrix-select"
                aria-label={`Status for ${row.req_code}`}
                value={row.status}
                onChange={(e) => updateRow(row.id, { status: e.target.value as ComplianceStatus })}
              >
                {complianceStatuses.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <div style={{ marginTop: 6 }}><Badge value={row.status} /></div>
            </td>
            <td style={{ minWidth: 200 }}>
              <textarea
                className="matrix-input"
                rows={3}
                value={row.remarks}
                placeholder="Notes, gaps, or questions…"
                onChange={(e) => updateRow(row.id, { remarks: e.target.value })}
              />
            </td>
            <td>
              <IconAction icon={Trash2} label={`Remove ${row.req_code}`} tone="danger" onClick={() => removeRow(row.id)} />
            </td>
          </tr>)}
        </tbody>
      </table>
    </div> : <Empty title="No compliance matrix rows yet" icon={<ClipboardCheck size={24} />}>
      {hasBidDocs ? (
        <div className="empty-action">
          <button
            type="button"
            className="button primary"
            disabled={Boolean(pending)}
            onClick={() => void save('/compliance-matrix/generate', { overwrite: false }, 'Analyzing documents & building compliance matrix…', 'Compliance matrix generated.')}
          >
            <Sparkles size={16} /> Generate Compliance Matrix
          </button>
        </div>
      ) : (
        <a className="button secondary" href={`#/${workspace.id}/documents`}>Upload a document in Documents first</a>
      )}
    </Empty>}
  </div>
}

function RequirementReview({ item, close }: { item: Requirement; close: () => void }) {
  const save = useSave()
  const { source } = useWorkspace()
  const { pending } = useActions()
  const context = item.contextual_interpretation
  const { text, note } = requirementCopy(item)
  const citation = item.evidence[0]
  return <Dialog title={item.active ? 'Review requirement' : 'View superseded requirement'} onClose={close} wide>
    <div className="badges"><Badge value={item.review} /><Badge value={item.type} /><span className="meta">Revision {item.revision}{item.model ? ` · ${item.model}` : ' · Manually authored'}</span></div>
    <p className="meta">Requirement ID <code>{item.id}</code></p>
    {text && <p><strong>{text}</strong></p>}
    {note && <p>{note}</p>}
    {item.consolidated_into && <p className="meta">Consolidated into <code>{item.consolidated_into}</code></p>}
    {item.ambiguity && <p className="warning-copy">{item.ambiguity}</p>}
    {(context?.section || item.source_context || context?.stakeholder || !!context?.unresolved_references?.length) &&
      <div className="source-context"><strong>Contextual interpretation</strong>
        {(context?.section || item.source_context) && <p>{context?.section || item.source_context}</p>}
        {context?.stakeholder && <p>Stakeholder · {context.stakeholder}</p>}
        {!!context?.unresolved_references?.length && <p>Unresolved references · {context.unresolved_references.join(', ')}</p>}
      </div>}
    {item.verification_flags?.length ? <p className="warning-copy">Verify against the source · {item.verification_flags.map(human).join(' · ')}</p> : null}
    <div className="button-row">
      {citation && <button className="button secondary small" onClick={() => source(citation)}>View source · {citation.locator}</button>}
      {item.active && item.review !== 'rejected' && <button className="button secondary small" disabled={Boolean(pending)} onClick={() => void save(`/requirements/${item.id}/explain`, undefined, 'Explaining requirement…', 'Plain-language explanation saved.')}>
        <Sparkles size={16} />{item.compliance_explanation ? 'Refresh explanation' : 'Explain requirement'}
      </button>}
    </div>
    {item.active ? <Form submit="Save requirement review" fields={[
      { name: 'statement', label: 'Requirement statement', type: 'textarea', value: item.statement, maxLength: 4000, required: true },
      { name: 'type', label: 'Fact type', options: factTypes, value: item.type },
      { name: 'category', label: 'Category', options: categories, value: item.category },
      { name: 'mandatory', label: 'Mandatory', options: mandatory, value: item.mandatory },
      { name: 'priority', label: 'Priority', options: priorities, value: item.priority },
      { name: 'review', label: 'Review decision', options: reviews, value: item.review },
      { name: 'disposition', label: 'Disposition', options: dispositions, value: item.disposition },
      { name: 'owner', label: 'Owner', value: item.owner },
      { name: 'response', label: 'Human-reviewed response', type: 'textarea', value: item.response },
      { name: 'rationale', label: 'Review rationale', type: 'textarea', value: item.rationale, required: true },
    ]} onSubmit={(v) => void save(`/requirements/${item.id}`, { ...v, expected_revision: item.revision }, 'Saving requirement review…', 'Requirement review saved.', close, 'PATCH')} /> : <>
      <p className="meta">{human(item.category)} · Mandatory {human(item.mandatory)} · Priority {human(item.priority)} · {human(item.disposition)}</p>
      {item.response && <p className="source-text">{item.response}</p>}{item.rationale && <p>{item.rationale}</p>}
    </>}
  </Dialog>
}

function Issues() {
  const { issues, requirements, docName } = useWorkspace()
  const { pending } = useActions()
  const [editing, setEditing] = useState<Issue>()
  const save = useSave()
  return <Panel title="Issue analysis" subtitle="Review AI findings for the requirements explicitly selected for analysis.">
    {issues.length ? <div className="record-list">{[...issues].reverse().map((item) => {
      const changed = Object.entries(item.requirement_revisions ?? {}).some(([id, revision]) => requirements.find((req) => req.id === id)?.revision !== revision)
      return <article className="record" key={item.id}><div className="item-head"><h3>{human(item.kind)}</h3><div className="badges"><Badge value={item.review} />{changed && <Badge value="source_revised" />}</div></div>
        <p>{item.description}</p>{item.question && <p className="source-text">Suggested clarification · {item.question}</p>}
        <details className="details"><summary>Affected requirements</summary><ul>{item.requirement_ids.map((id) => {
          const requirement = requirements.find((row) => row.id === id)
          return <li key={id}>{requirement ? requirementCopy(requirement).text ?? docName(requirement.document_id) : id}</li>
        })}</ul></details>
        {item.review_rationale && <p className="meta">{item.review_rationale}</p>}
        <IconAction icon={ClipboardCheck} label="Review issue" disabled={Boolean(pending)} onClick={() => setEditing(item)} />
      </article>
    })}</div> : <NoRecords title="No issue findings">Select two to thirty active requirements in the matrix to run a cross-check.</NoRecords>}
    {editing && <Dialog title="Review issue" onClose={() => setEditing(undefined)}><p>{editing.description}</p><Cite citations={editing.evidence} /><Form submit="Save issue review" fields={[
      { name: 'decision', label: 'Decision', options: ['confirmed', 'dismissed'], value: editing.review === 'pending' ? undefined : editing.review },
      { name: 'rationale', label: 'Review rationale', type: 'textarea', value: editing.review_rationale, required: true },
    ]} onSubmit={(v) => void save(`/issues/${editing.id}/review?${new URLSearchParams(v)}`, undefined, 'Saving issue review…', 'Issue review recorded.', () => setEditing(undefined))} /></Dialog>}
  </Panel>
}

export function ResponsesPage() {
  const { requirements, drafts, requirementName } = useWorkspace()
  const accepted = requirements.filter((item) => item.active && item.review === 'accepted')
  const save = useSave()
  const { pending } = useActions()
  const [editing, setEditing] = useState<string>()
  const editingDraft = drafts.find((item) => item.id === editing)
  return <div className="stack">
    <Panel title="Generate a draft" subtitle="Ollama uses eligible company evidence and reports any gaps. Review every claim before using the draft.">
      {accepted.length ? <Form submit="Generate draft" fields={[{ name: 'requirement', label: 'Accepted requirement', options: [{ value: '', label: 'Select a requirement' }, ...accepted.map((item) => ({ value: item.id, label: item.statement }))], required: true, wide: true }]}
        onSubmit={(v) => void save<Draft>(`/requirements/${v.requirement}/draft`, undefined, 'Ollama is retrieving evidence and drafting a response…', (draft) => `Draft saved · ${draft.claims.length} supported claims · ${draft.gaps.length} gaps.`, (draft) => setEditing(draft.id))} />
      : <Empty title="No accepted requirements" icon={<FilePenLine size={23} />}>Accept an active requirement in Compliance before drafting a response.</Empty>}
    </Panel>
    <Panel title="Response drafts" subtitle="Record the final human-reviewed response on the requirement in Compliance.">
      {drafts.length ? <div className="record-list">{[...drafts].reverse().map((item) => <article className="record" key={item.id}>
        <div className="item-head"><div><h3>{requirementName(item.requirement_id)}</h3><p className="meta">{item.model} · {human(item.retrieval_mode)} retrieval · {dateTime(item.updated_at)}</p></div><Badge value={item.stale ? 'stale' : item.review} /></div>
        <p className="muted">{item.claims.length} claims · {item.gaps.length} gaps{item.invalidated_by && ` · ${human(item.invalidated_by)}`}</p>
        {item.response && <p className="truncate-copy">{item.response}</p>}
        <IconAction icon={item.stale ? Eye : ClipboardCheck} label={item.stale ? 'View draft' : 'Review draft'} disabled={Boolean(pending)} onClick={() => setEditing(item.id)} />
      </article>)}</div> : <NoRecords title="No drafts recorded">Generate a draft for an accepted requirement.</NoRecords>}
    </Panel>
    {editingDraft && <DraftDialog key={`${editingDraft.id}-${editingDraft.revision}`} item={editingDraft} close={() => setEditing(undefined)} />}
  </div>
}

function DraftDialog({ item, close }: { item: Draft; close: () => void }) {
  const save = useSave()
  const { requirementName } = useWorkspace()
  return <Dialog title={item.stale ? 'View stale draft' : 'Review response draft'} onClose={close} wide>
    <h3>{requirementName(item.requirement_id)}</h3><p className="meta">Draft revision {item.revision} · Requirement revision {item.requirement_revision} · {item.model}</p>
    {item.claims.map((claim, index) => <div className="source-block" key={index}><p>{claim.text}</p><Cite citations={claim.evidence} /></div>)}
    {item.gaps.length > 0 && <div className="warning-copy"><strong>Evidence gaps</strong><ul className="plain-list">{item.gaps.map((gap, index) => <li key={index}>{gap}</li>)}</ul></div>}
    {item.stale ? <div className="source-text">{item.response || 'No draft response was generated.'}</div> : <Form submit="Save draft review" fields={[
      { name: 'review', label: 'Review decision', options: item.claims.length ? reviews : ['pending', 'rejected'], value: item.review },
      { name: 'response', label: 'Reviewed draft response', type: 'textarea', value: item.response, maxLength: 30000 },
      { name: 'rationale', label: 'Review rationale', type: 'textarea', value: item.rationale, required: true },
    ]} onSubmit={(v) => void save(`/drafts/${item.id}`, { ...v, expected_revision: item.revision }, 'Saving draft review…', 'Draft review saved.', close, 'PATCH')} />}
  </Dialog>
}
