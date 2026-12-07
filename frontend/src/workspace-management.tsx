import { useState } from 'react'
import { FilePlus2 } from 'lucide-react'
import { ApiError, send, type UploadResult, type Workspace } from './api'
import { Dialog, Form, useActions } from './ui'

export function WorkspaceForm({ workspace, close, saved }: {
  workspace?: Workspace; close: () => void; saved: (workspace: Workspace) => void | Promise<void>
}) {
  const { run, pending } = useActions()
  const [file, setFile] = useState<File | null>(null)
  const [analyzeOnUpload, setAnalyzeOnUpload] = useState(true)
  const [createdWs, setCreatedWs] = useState<Workspace>()
  const editing = Boolean(workspace)
  const dueDate = workspace?.due_date
  const dateInput = !dueDate || /^\d{4}-\d{2}-\d{2}$/.test(dueDate)

  return <Dialog title={editing ? 'Edit workspace' : 'Create workspace'} onClose={close} wide>
    <Form submit={editing ? 'Save changes' : 'Create workspace'} fields={[
      { name: 'title', label: 'Workspace Name', value: workspace?.title, maxLength: 200, required: true, wide: true },
      { name: 'customer', label: 'Company Name', value: workspace?.customer, maxLength: 200, required: true },
      { name: 'event_type', label: 'Document Type', value: workspace?.event_type ?? 'RFP', options: [
        { value: 'RFQ', label: 'RFQ (Request for Quotation)' },
        { value: 'RFP', label: 'RFP (Request for Proposal)' },
        { value: 'RFI', label: 'RFI (Request for Information)' },
      ] },
      { name: 'company_website', label: 'Company Website (optional)', value: workspace?.company_website, maxLength: 300 },
      { name: 'contact_person', label: 'Contact Person (optional)', value: workspace?.contact_person, maxLength: 200 },
      { name: 'contact_email', label: 'Contact Email (optional)', value: workspace?.contact_email, type: 'email', maxLength: 254 },
      { name: 'reference_number', label: 'Reference Number', value: workspace?.reference_number, maxLength: 120 },
      { name: 'due_date', label: 'Submission Deadline', value: dueDate, type: dateInput ? 'date' : 'text' },
      { name: 'project_description', label: 'Project Description', value: workspace?.project_description, type: 'textarea', maxLength: 4000, wide: true },
    ]} onSubmit={(values) => {
      values.title = values.title.trim()
      values.customer = values.customer.trim()
      if (workspace) {
        const changed = Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== (workspace[key as keyof Workspace] ?? '')))
        void run('Saving workspace…', () => send<Workspace>(`/api/workspaces/${workspace.id}`, {
          ...changed, expected_revision: workspace.revision ?? 1,
        }, 'PATCH'), saved, 'Workspace updated.')
      } else {
        void run(
          file ? (analyzeOnUpload ? 'Creating workspace, parsing document & running AI analysis…' : 'Creating workspace & uploading document…') : 'Creating workspace…',
          async () => {
            const created = createdWs ?? await send<Workspace>('/api/workspaces', values)
            setCreatedWs(created)
            if (file) {
              const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
              if (!['pdf', 'docx', 'xlsx'].includes(ext)) {
                throw new Error('Only PDF, DOCX, and XLSX documents are allowed in this form.')
              }
              const formData = new FormData()
              formData.append('role', 'bid')
              formData.append('ocr', 'true')
              formData.append('tables', 'true')
              formData.append('files', file)
              const uploadRes = await send<{ results: UploadResult[] }>(`/api/workspaces/${created.id}/documents`, formData)
              const first = uploadRes.results[0]
              if (!first || first.status === 'error' || first.status === 'unsupported') {
                throw new Error(first?.detail || `Workspace '${created.title}' was created, but '${file.name}' could not be read.`)
              }
              if (first.status !== 'duplicate' && !first.blocks) {
                throw new Error(`Workspace '${created.title}' was created, but no readable text was found in '${file.name}'.`)
              }
              if (analyzeOnUpload && first.document_id) {
                await send(`/api/workspaces/${created.id}/documents/${first.document_id}/analyze`)
              }
            }
            return created
          },
          saved,
          file ? 'Workspace created and document processed.' : 'Workspace created.',
        )
      }
    }}>
      {!editing && <div className="wide-field upload-form" style={{ marginTop: 12 }}>
        <label className="upload-target">
          <FilePlus2 size={22} />
          <strong>Upload Document (PDF, DOCX, or XLSX — optional)</strong>
          <input
            type="file"
            accept=".pdf,.docx,.xlsx"
            disabled={Boolean(pending)}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
          <small>{file ? `Selected: ${file.name}` : 'Upload an RFQ, RFP, or RFI document now or later inside Documents.'}</small>
        </label>
        {file && <label className="check">
          <input type="checkbox" checked={analyzeOnUpload} onChange={(e) => setAnalyzeOnUpload(e.target.checked)} />
          Automatically run AI Document Analysis & build Compliance Matrix
        </label>}
      </div>}
    </Form>
  </Dialog>
}

export function DeleteWorkspaceDialog({ workspace, close, deleted }: {
  workspace: Workspace; close: () => void; deleted: () => void | Promise<void>
}) {
  const { run, pending, clear } = useActions()
  return <Dialog title="Delete workspace" onClose={close}>
    <p>Move <strong>{workspace.title}</strong> to Trash?</p>
    <p className="muted">Its documents, requirements, compliance matrix, and email drafts will be hidden from the active workspace. You can restore them together from Trash.</p>
    <div className="form-actions workspace-actions">
      <button className="button secondary" disabled={Boolean(pending)} onClick={() => { clear(); close() }}>Cancel</button>
      <button className="button danger" disabled={Boolean(pending)} onClick={() => void run('Moving workspace to Trash…',
        () => send(`/api/workspaces/${workspace.id}?expected_revision=${workspace.revision ?? 1}`, undefined, 'DELETE'),
        deleted, 'Workspace moved to Trash.')}>Move to Trash</button>
    </div>
  </Dialog>
}

export function EmptyTrashDialog({ workspaces, close, refresh }: {
  workspaces: Workspace[]; close: () => void; refresh: () => Promise<void>
}) {
  const { run, pending, clear } = useActions()
  const count = workspaces.length
  const expected_revisions = Object.fromEntries(workspaces.map((item) => [item.id, item.revision ?? 1]))
  return <Dialog title="Empty Workspace Trash" onClose={close}>
    <p>Permanently delete {count} {count === 1 ? 'workspace' : 'workspaces'} from Trash?</p>
    <p className="muted">Their documents, requirements, compliance matrix, email drafts, and audit history will be permanently removed.</p>
    <div className="form-actions workspace-actions">
      <button className="button secondary" disabled={Boolean(pending)} onClick={() => { clear(); close() }}>Cancel</button>
      <button className="button danger" disabled={Boolean(pending)} onClick={() => void run('Emptying Workspace Trash…', async () => {
        try {
          return await send<{ deleted_count: number }>('/api/workspaces/trash', { expected_revisions }, 'DELETE')
        } catch (error) {
          if (error instanceof ApiError && error.status === 409) {
            await refresh()
            close()
          }
          throw error
        }
      }, async () => { close(); await refresh() }, ({ deleted_count }) => `${deleted_count} ${deleted_count === 1 ? 'workspace' : 'workspaces'} permanently deleted.`)}>Delete all permanently</button>
    </div>
  </Dialog>
}
