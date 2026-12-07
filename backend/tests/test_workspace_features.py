import io
import pytest
from docx import Document as DocxDocument
from fastapi.testclient import TestClient
from openpyxl import Workbook
from workspace_features import (
    ComplianceSuggestionList,
    DocumentAnalysisOutput,
    EmailDraftOutput,
    determine_email_situation,
)


class FeatureFakeModel:
    model = 'fake:1'
    embedding = 'fake-embedding:1'
    context = 4096
    output = 1280
    last_metrics = {}

    def __init__(self, *args):
        pass

    def identity(self):
        return {self.model: 'sha256:fake', self.embedding: 'sha256:embed'}

    def close(self):
        pass

    def embed(self, texts):
        return [[1.0, 0.5] for _ in texts]

    def generate(self, schema, task, data, **options):
        if schema is DocumentAnalysisOutput:
            return DocumentAnalysisOutput(
                summary='RFQ for enterprise cloud backup and support.',
                important_requirements=['Provide 24/7 support desk'],
                technical_requirements=['Encrypt backups with AES-256'],
                commercial_requirements=['Submit firm fixed pricing in USD'],
                delivery_requirements=['Deliver initial deployment within 30 days'],
                certification_requirements=['Provide ISO 27001 certificate'],
                submission_deadlines=['Submit proposal by 2026-12-20 17:00 UTC'],
            )
        if schema is ComplianceSuggestionList:
            # Deliberately try returning Compliant to verify the backend guardrail blocks it without evidence.
            return ComplianceSuggestionList(
                suggestions=[
                    {
                        'index': item['index'],
                        'status': 'Compliant',
                        'company_response': 'Supported by approved company ISO policy.',
                        'remarks': 'Verified against knowledge.',
                    }
                    for item in data.get('items', data.get('requirements', []))
                ]
            )
        if schema is EmailDraftOutput:
            ws = data['workspace']
            return EmailDraftOutput(
                subject=f"{ws['document_type']} {ws['reference_number']} - {ws['workspace_name']}",
                body=f"Dear {ws['contact_person']},\n\nRegarding {ws['company_name']} project.\n",
                missing_fields_noted=[],
            )
        raise AssertionError(f'Unexpected schema: {schema}')


@pytest.fixture
def client(tmp_path, monkeypatch):
    import main
    from store import Store

    monkeypatch.setattr(main, 'DB', Store(tmp_path))
    monkeypatch.setattr(main, 'TOKEN', 'test')
    monkeypatch.setattr(main, 'Ollama', FeatureFakeModel)
    return TestClient(main.app, headers={'Authorization': 'Bearer test'})


def _make_docx_bytes(lines: list[str]) -> bytes:
    doc = DocxDocument()
    for line in lines:
        doc.add_paragraph(line)
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def _make_xlsx_bytes(rows: list[list[str]]) -> bytes:
    wb = Workbook()
    ws = wb.active
    for row in rows:
        ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_workspace_fields_analysis_matrix_guardrail_and_emails(client):
    # 1. Create workspace with all new fields
    resp = client.post(
        '/api/workspaces',
        json={
            'title': 'Cloud Backup Bid',
            'event_type': 'RFQ',
            'customer': 'Acme Corp',
            'company_website': 'https://acme.example.com',
            'contact_person': 'Jane Buyer',
            'contact_email': 'jane@acme.example.com',
            'reference_number': 'RFQ-2026-44',
            'due_date': '2026-12-20',
            'project_description': 'Managed backup solution',
        },
    )
    assert resp.status_code == 201, resp.text
    ws = resp.json()
    wid = ws['id']
    assert ws['reference_number'] == 'RFQ-2026-44'
    assert ws['contact_email'] == 'jane@acme.example.com'

    # 2. Upload DOCX and XLSX documents
    docx_bytes = _make_docx_bytes(['Must encrypt backups with AES-256 and provide ISO 27001.'])
    xlsx_bytes = _make_xlsx_bytes([['Item', 'Requirement'], ['1', 'Deliver within 30 days']])
    up = client.post(
        f'/api/workspaces/{wid}/documents',
        files=[
            ('files', ('rfq.docx', docx_bytes, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
            ('files', ('schedule.xlsx', xlsx_bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')),
        ],
        data={'role': 'bid', 'ocr': 'false', 'tables': 'false'},
    )
    assert up.status_code == 200, up.text
    doc_id = up.json()['results'][0]['document_id']

    # 3. AI Document Analysis + Compliance Matrix creation (without approved company knowledge)
    analyzed = client.post(f'/api/workspaces/{wid}/documents/{doc_id}/analyze')
    assert analyzed.status_code == 200, analyzed.text
    payload = analyzed.json()
    assert payload['analysis']['technical_requirements'] == ['Encrypt backups with AES-256']
    assert payload['analysis']['certification_requirements'] == ['Provide ISO 27001 certificate']
    matrix = payload['compliance_matrix']
    assert matrix['summary']['total'] == 6
    # Guardrail check: without company evidence, NEVER mark Compliant automatically
    assert matrix['summary']['compliant'] == 0
    assert all(row['status'] in ('Not Evaluated', 'Clarification Required') for row in matrix['items'])

    # 4. Save manual edits to Compliance Matrix
    edited_items = matrix['items']
    edited_items[0]['status'] = 'Compliant'
    edited_items[0]['company_response'] = 'Our 24/7 NOC supports round-the-clock operations.'
    edited_items[0]['remarks'] = 'Verified internally.'
    edited_items[1]['status'] = 'Clarification Required'
    edited_items[1]['remarks'] = 'Clarify key rotation frequency.'

    saved = client.post(
        f'/api/workspaces/{wid}/compliance-matrix/save',
        json={'items': edited_items, 'deleted_ids': []},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()['summary']['compliant'] == 1
    assert saved.json()['summary']['clarification_required'] == 1

    # 5. Generate Email Draft, Save, Reopen, Edit, and check Summaries
    gen = client.post(f'/api/workspaces/{wid}/emails/generate', json={})
    assert gen.status_code == 200, gen.text
    draft = gen.json()
    assert draft['recipient'] == 'jane@acme.example.com'
    assert draft['situation_case'] == 'clarification_needed'
    assert 'RFQ-2026-44' in draft['subject']

    created_email = client.post(f'/api/workspaces/{wid}/emails', json=draft)
    assert created_email.status_code == 201, created_email.text
    eid = created_email.json()['id']

    updated_email = client.patch(
        f'/api/workspaces/{wid}/emails/{eid}',
        json={**draft, 'subject': 'Updated Subject'},
    )
    assert updated_email.status_code == 200
    assert updated_email.json()['subject'] == 'Updated Subject'

    emails = client.get(f'/api/workspaces/{wid}/emails').json()
    assert len(emails) == 1 and emails[0]['subject'] == 'Updated Subject'

    summaries = client.get('/api/workspaces/summaries').json()
    assert summaries[wid]['compliance_summary']['compliant'] == 1
    assert summaries[wid]['email_draft_count'] == 1


def test_unreadable_document_returns_clear_error(client):
    wid = client.post('/api/workspaces', json={'title': 'Empty Doc Test', 'customer': 'Beta'}).json()['id']
    up = client.post(
        f'/api/workspaces/{wid}/documents',
        files={'files': ('empty.txt', b'   ')},
        data={'role': 'bid', 'ocr': 'false', 'tables': 'false'},
    )
    doc_id = up.json()['results'][0]['document_id']
    res = client.post(f'/api/workspaces/{wid}/documents/{doc_id}/analyze')
    assert res.status_code == 422
    assert 'Could not read any text' in res.json()['detail']


def test_determine_email_situation_cases():
    ws = {'contact_email': 'a@b.com', 'contact_person': 'Alex', 'reference_number': 'R-1', 'due_date': '2026-12-30'}
    assert determine_email_situation(ws, [], [])[0] == 'missing_requirements'
    assert determine_email_situation(ws, [{}], [{'status': 'Compliant'}])[0] == 'requirements_fulfilled'
    assert determine_email_situation(ws, [{}], [{'status': 'Compliant'}, {'status': 'Partially Compliant'}])[0] == 'partially_fulfilled'
    assert determine_email_situation(ws, [{}], [{'status': 'Clarification Required'}])[0] == 'clarification_needed'
    assert determine_email_situation(ws, [{}], [{'status': 'Non-Compliant'}])[0] == 'missing_requirements'
