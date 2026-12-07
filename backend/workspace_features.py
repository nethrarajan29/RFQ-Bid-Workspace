"""Workspace-level AI document analysis, automatic compliance matrix, and intelligent email drafting."""
from __future__ import annotations
import json
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field
from ai import ModelError, norm, retrieve, source
from store import now, uid

COMPLIANCE_STATUSES = (
    'Compliant',
    'Partially Compliant',
    'Non-Compliant',
    'Clarification Required',
    'Not Evaluated',
)
ComplianceStatus = Literal[
    'Compliant',
    'Partially Compliant',
    'Non-Compliant',
    'Clarification Required',
    'Not Evaluated',
]
EmailCase = Literal[
    'requirements_fulfilled',
    'partially_fulfilled',
    'missing_requirements',
    'clarification_needed',
]

CASE_LABELS: dict[str, str] = {
    'requirements_fulfilled': 'Case 1: Requirements Fulfilled',
    'partially_fulfilled': 'Case 2: Partially Fulfilled Requirements',
    'missing_requirements': 'Case 3: Missing Requirements',
    'clarification_needed': 'Case 4: Clarification Needed',
}

ANALYSIS_CATEGORIES = (
    ('important_requirements', 'Important'),
    ('technical_requirements', 'Technical'),
    ('commercial_requirements', 'Commercial'),
    ('delivery_requirements', 'Delivery'),
    ('certification_requirements', 'Certification & Documentation'),
    ('submission_deadlines', 'Submission'),
)


class StrictModel(BaseModel):
    model_config = ConfigDict(extra='forbid')


class DocumentAnalysisOutput(StrictModel):
    summary: str = Field(default='', max_length=2000)
    important_requirements: list[str] = Field(default_factory=list, max_length=40)
    technical_requirements: list[str] = Field(default_factory=list, max_length=40)
    commercial_requirements: list[str] = Field(default_factory=list, max_length=40)
    delivery_requirements: list[str] = Field(default_factory=list, max_length=40)
    certification_requirements: list[str] = Field(default_factory=list, max_length=40)
    submission_deadlines: list[str] = Field(default_factory=list, max_length=30)


class ComplianceSuggestion(StrictModel):
    index: int = Field(ge=0)
    status: ComplianceStatus
    company_response: str = Field(default='', max_length=2000)
    remarks: str = Field(default='', max_length=1000)


class ComplianceSuggestionList(StrictModel):
    suggestions: list[ComplianceSuggestion] = Field(default_factory=list, max_length=40)


class EmailDraftOutput(StrictModel):
    subject: str = Field(min_length=3, max_length=300)
    body: str = Field(min_length=10, max_length=12000)
    missing_fields_noted: list[str] = Field(default_factory=list, max_length=20)


def _dedupe_strings(items: list[str]) -> list[str]:
    """Preserve order while removing blank or near-duplicate lines."""
    seen: set[str] = set()
    out: list[str] = []
    for raw in items:
        text = ' '.join(str(raw or '').split()).strip()
        if len(text) < 3:
            continue
        key = text.casefold()
        if key not in seen:
            seen.add(key)
            out.append(text)
    return out


def _chunk_blocks(blocks: list[dict], char_budget: int = 5000) -> list[list[dict]]:
    """Group parsed document blocks into context-safe batches for local models."""
    batches: list[list[dict]] = []
    current: list[dict] = []
    size = 0
    for block in blocks:
        text = (block.get('text') or '').strip()
        if not text:
            continue
        entry_len = len(block.get('locator', '')) + len(text) + 40
        if current and size + entry_len > char_budget:
            batches.append(current)
            current = []
            size = 0
        current.append(block)
        size += entry_len
    if current:
        batches.append(current)
    return batches


def format_readable_text(blocks: list[dict], max_chars: int = 50000) -> str:
    """Format parsed document blocks into readable plain text with section locators."""
    parts: list[str] = []
    total = 0
    for block in blocks:
        text = (block.get('text') or '').strip()
        if not text:
            continue
        locator = block.get('locator') or 'Section'
        chunk = f'[{locator}]\n{text}'
        if total + len(chunk) > max_chars:
            parts.append('... [Additional document text truncated for preview; browse full blocks in Documents.]')
            break
        parts.append(chunk)
        total += len(chunk) + 2
    return '\n\n'.join(parts)


def analyze_document(model, doc: dict, blocks: list[dict]) -> dict:
    """Analyze a parsed document using Ollama and categorize requirements without inventing facts."""
    usable = [b for b in blocks if (b.get('text') or '').strip()]
    if not usable:
        raise ValueError(
            f"Could not read any text from '{doc['name']}'. "
            'The file may be empty, password-protected, corrupted, or a scanned image without readable text.'
        )
    task = (
        'Analyze this procurement document excerpt (RFQ, RFP, or RFI). '
        'Extract ONLY requirements, deadlines, and conditions explicitly stated in the supplied text. '
        'Do NOT invent prices, dates, certifications, or capabilities that are not in the text. '
        'Group items into: important_requirements, technical_requirements, commercial_requirements, '
        'delivery_requirements, certification_requirements, and submission_deadlines. '
        'Leave a list empty if that category does not appear in the excerpt. '
        'Write a brief factual summary of what the excerpt covers.'
    )
    merged: dict[str, list[str]] = {field: [] for field, _ in ANALYSIS_CATEGORIES}
    summaries: list[str] = []
    for batch in _chunk_blocks(usable):
        payload = {
            'document_name': doc['name'],
            'sections': [
                {'locator': b.get('locator', ''), 'context': b.get('context', ''), 'text': b['text'][:4500]}
                for b in batch
            ],
        }
        result = model.generate(DocumentAnalysisOutput, task, payload)
        if result.summary.strip():
            summaries.append(result.summary.strip())
        for field, _ in ANALYSIS_CATEGORIES:
            merged[field].extend(getattr(result, field))

    record = {
        'document_id': doc['id'],
        'document_name': doc['name'],
        'summary': ' '.join(summaries[:3])[:2000] if summaries else 'Document analyzed.',
        'extracted_text': format_readable_text(usable),
        'block_count': len(usable),
        'model': getattr(model, 'model', 'ollama'),
        'analyzed_at': now(),
        **{field: _dedupe_strings(values) for field, values in merged.items()},
    }
    return record


def compliance_summary(items: list[dict]) -> dict:
    """Compute summary counts for the compliance matrix."""
    counts = {status: 0 for status in COMPLIANCE_STATUSES}
    for item in items:
        status = item.get('status', 'Not Evaluated')
        counts[status] = counts.get(status, 0) + 1
    return {
        'total': len(items),
        'compliant': counts['Compliant'],
        'partially_compliant': counts['Partially Compliant'],
        'non_compliant': counts['Non-Compliant'],
        'clarification_required': counts['Clarification Required'],
        'not_evaluated': counts['Not Evaluated'],
        'pending': counts['Clarification Required'] + counts['Not Evaluated'],
    }


def _collect_candidate_requirements(analyses: list[dict], extracted_reqs: list[dict], doc_names: dict[str, str]) -> list[dict]:
    """Collect unique customer requirements from AI document analyses and extracted requirements."""
    candidates: list[dict] = []
    seen: set[str] = set()

    for analysis in analyses:
        doc_id = analysis.get('document_id', '')
        doc_name = analysis.get('document_name') or doc_names.get(doc_id, '')
        for field, category_label in ANALYSIS_CATEGORIES:
            for statement in analysis.get(field, []):
                key = norm(statement).casefold()
                if key and key not in seen:
                    seen.add(key)
                    candidates.append({
                        'document_id': doc_id,
                        'document_name': doc_name,
                        'category': category_label,
                        'customer_requirement': statement,
                    })

    category_map = {
        'technical': 'Technical',
        'functional': 'Technical',
        'security': 'Technical',
        'privacy': 'Technical',
        'financial': 'Commercial',
        'legal': 'Commercial',
        'delivery': 'Delivery',
        'service': 'Delivery',
        'submission': 'Submission',
        'esg': 'Certification & Documentation',
    }
    for req in extracted_reqs:
        if not req.get('active', True) or req.get('review') == 'rejected':
            continue
        statement = (req.get('normalized_requirement') or req.get('statement') or '').strip()
        key = norm(statement).casefold()
        if not key or key in seen:
            continue
        seen.add(key)
        raw_cat = (req.get('category') or '').lower()
        candidates.append({
            'document_id': req.get('document_id', ''),
            'document_name': doc_names.get(req.get('document_id', ''), ''),
            'category': category_map.get(raw_cat, 'Important'),
            'customer_requirement': statement,
        })
    return candidates


def _clarification_needed_heuristic(text: str) -> bool:
    """Identify requirements that explicitly ask questions or appear underspecified."""
    lower = text.lower()
    markers = ('?', 'tbd', 'to be confirmed', 'specify', 'clarify', 'if applicable', 'as agreed', 'upon request')
    return any(marker in lower for marker in markers)


def _evaluate_batch_without_knowledge(model, batch: list[dict]) -> dict[int, dict]:
    """Suggest Not Evaluated or Clarification Required when no company evidence exists."""
    task = (
        'No approved company capability or knowledge information is available yet. '
        'For each customer requirement, do NOT mark it Compliant and do NOT invent company capabilities. '
        'Choose ONLY "Clarification Required" (if the requirement itself is vague, ambiguous, or asks a question) '
        'or "Not Evaluated" (when company information is needed to evaluate compliance). '
        'Leave company_response empty and explain briefly in remarks what company info or clarification is needed.'
    )
    payload = {
        'requirements': [{'index': i, 'category': item['category'], 'requirement': item['customer_requirement']} for i, item in enumerate(batch)]
    }
    out: dict[int, dict] = {}
    try:
        result = model.generate(ComplianceSuggestionList, task, payload)
        for s in result.suggestions:
            status = 'Clarification Required' if s.status == 'Clarification Required' else 'Not Evaluated'
            remarks = s.remarks.strip() or (
                'Requirement contains open details; clarify with customer.'
                if status == 'Clarification Required'
                else 'No supporting company information uploaded yet. Add company response or upload Knowledge sources.'
            )
            out[s.index] = {'status': status, 'company_response': '', 'remarks': remarks}
    except ModelError:
        pass

    for i, item in enumerate(batch):
        if i not in out:
            needs_clarification = _clarification_needed_heuristic(item['customer_requirement'])
            out[i] = {
                'status': 'Clarification Required' if needs_clarification else 'Not Evaluated',
                'company_response': '',
                'remarks': (
                    'Clarification may be needed on specific scope or terms.'
                    if needs_clarification
                    else 'No supporting company information available yet.'
                ),
            }
    return out


def _evaluate_batch_with_knowledge(model, batch: list[dict], knowledge_blocks: list[dict]) -> dict[int, dict]:
    """Suggest initial compliance status strictly grounded in retrieved approved company evidence."""
    items_payload = []
    evidence_available: dict[int, bool] = {}
    for i, item in enumerate(batch):
        hits, _ = retrieve(getattr(model, 'local', model), item['customer_requirement'], knowledge_blocks, 3)
        evidence_available[i] = bool(hits)
        items_payload.append({
            'index': i,
            'category': item['category'],
            'customer_requirement': item['customer_requirement'],
            'approved_company_evidence': [source(h)['text'][:900] for h in hits],
        })

    task = (
        'Compare each customer requirement against approved_company_evidence only. '
        'Never mark Compliant unless approved_company_evidence explicitly supports fulfilling the requirement. '
        'If approved_company_evidence is empty or unrelated, mark "Not Evaluated" or "Clarification Required" and leave company_response empty. '
        'If evidence covers only part of the requirement, mark "Partially Compliant" and note the gap in remarks. '
        'If evidence contradicts or shows inability to meet it, mark "Non-Compliant". '
        'Never invent prices, certifications, delivery commitments, or capabilities.'
    )
    out: dict[int, dict] = {}
    result = model.generate(ComplianceSuggestionList, task, {'items': items_payload})
    for s in result.suggestions:
        has_evidence = evidence_available.get(s.index, False)
        resp = s.company_response.strip() if has_evidence else ''
        status = s.status
        # Guardrail: never claim Compliant without supporting evidence and response text.
        if not has_evidence or (status == 'Compliant' and not resp):
            status = 'Clarification Required' if status == 'Clarification Required' else 'Not Evaluated'
            resp = ''
        remarks = s.remarks.strip() or (
            'Based on approved knowledge sources.' if has_evidence else 'No supporting company evidence found.'
        )
        out[s.index] = {'status': status, 'company_response': resp, 'remarks': remarks}

    for i in range(len(batch)):
        if i not in out:
            out[i] = {
                'status': 'Not Evaluated',
                'company_response': '',
                'remarks': 'Pending manual review.',
            }
    return out


def generate_compliance_items(
    model,
    existing_items: list[dict],
    analyses: list[dict],
    extracted_reqs: list[dict],
    knowledge_blocks: list[dict],
    doc_names: dict[str, str],
    *,
    overwrite: bool = False,
) -> list[dict]:
    """Build or refresh compliance matrix rows from analyzed requirements and company knowledge."""
    candidates = _collect_candidate_requirements(analyses, extracted_reqs, doc_names)
    existing_by_key = {norm(row['customer_requirement']).casefold(): row for row in existing_items}

    to_evaluate: list[dict] = []
    preserved: dict[str, dict] = {}
    for cand in candidates:
        key = norm(cand['customer_requirement']).casefold()
        existing = existing_by_key.get(key)
        if existing and not overwrite:
            preserved[key] = existing
        else:
            to_evaluate.append(cand)

    evaluated: dict[str, dict] = {}
    for start in range(0, len(to_evaluate), 10):
        batch = to_evaluate[start:start + 10]
        suggestions = (
            _evaluate_batch_with_knowledge(model, batch, knowledge_blocks)
            if knowledge_blocks
            else _evaluate_batch_without_knowledge(model, batch)
        )
        for i, cand in enumerate(batch):
            key = norm(cand['customer_requirement']).casefold()
            s = suggestions[i]
            evaluated[key] = {**cand, **s}

    rows: list[dict] = []
    seen_keys: set[str] = set()
    # Keep manual rows that were not derived from documents first if overwrite=False
    for cand in candidates:
        key = norm(cand['customer_requirement']).casefold()
        if key in seen_keys:
            continue
        seen_keys.add(key)
        if key in preserved:
            rows.append(preserved[key])
        else:
            ev = evaluated[key]
            rows.append({
                'id': existing_by_key[key]['id'] if key in existing_by_key else uid(),
                'req_code': '',
                'document_id': ev['document_id'],
                'document_name': ev['document_name'],
                'category': ev['category'],
                'customer_requirement': ev['customer_requirement'],
                'company_response': ev['company_response'],
                'status': ev['status'],
                'suggested_status': ev['status'],
                'remarks': ev['remarks'],
                'updated_at': now(),
            })

    for row in existing_items:
        key = norm(row['customer_requirement']).casefold()
        if key not in seen_keys:
            seen_keys.add(key)
            rows.append(row)

    for idx, row in enumerate(rows, start=1):
        row['req_code'] = f'REQ-{idx:03d}'
    return rows


def determine_email_situation(
    workspace: dict,
    analyses: list[dict],
    matrix_items: list[dict],
    case_override: EmailCase | None = None,
) -> tuple[EmailCase, list[str]]:
    """Determine which email scenario applies and collect any missing workspace/compliance info."""
    missing: list[str] = []
    if not (workspace.get('contact_email') or '').strip():
        missing.append('Recipient contact email is missing (fill in Recipient before sending).')
    if not (workspace.get('contact_person') or '').strip():
        missing.append('Contact person name is missing.')
    if not (workspace.get('reference_number') or '').strip():
        missing.append('RFQ/RFP/RFI reference number is missing.')
    if not (workspace.get('due_date') or '').strip():
        missing.append('Submission deadline is not specified.')

    summary = compliance_summary(matrix_items)
    total = summary['total']

    if not analyses and total == 0:
        missing.append('No document analysis or requirements have been extracted yet.')
    if summary['not_evaluated'] > 0:
        missing.append(f"{summary['not_evaluated']} requirement(s) are still Not Evaluated and need company information.")
    if summary['non_compliant'] > 0:
        missing.append(f"{summary['non_compliant']} requirement(s) are marked Non-Compliant.")
    if summary['clarification_required'] > 0:
        missing.append(f"{summary['clarification_required']} requirement(s) require clarification from the customer.")

    if case_override:
        return case_override, missing

    if total == 0:
        return 'missing_requirements', missing
    if summary['compliant'] == total:
        return 'requirements_fulfilled', missing
    if summary['clarification_required'] > 0 and summary['non_compliant'] == 0 and summary['partially_compliant'] == 0:
        return 'clarification_needed', missing
    if summary['non_compliant'] > 0 or (summary['compliant'] == 0 and summary['partially_compliant'] == 0):
        return 'missing_requirements', missing
    if summary['clarification_required'] > 0 and summary['compliant'] == 0:
        return 'clarification_needed', missing
    return 'partially_fulfilled', missing


def generate_email_draft(
    model,
    workspace: dict,
    analyses: list[dict],
    matrix_items: list[dict],
    case_override: EmailCase | None = None,
) -> dict:
    """Use Ollama to draft a factual, scenario-appropriate email from workspace and compliance data."""
    situation, missing_info = determine_email_situation(workspace, analyses, matrix_items, case_override)
    summary = compliance_summary(matrix_items)

    case_instructions = {
        'requirements_fulfilled': (
            'CASE 1 (Requirements Fulfilled): Write a polished, professional email acknowledging completion of the '
            'requirements review for this project, summarizing readiness to prepare/submit the compliant proposal before '
            'the deadline, and noting only verified details. If any contact/pricing/signature details still need to be '
            'filled in before sending, use clear placeholders like [INSERT ...].'
        ),
        'partially_fulfilled': (
            'CASE 2 (Partially Fulfilled Requirements): Write a professional email noting progress on the review, '
            'clearly explaining which requirements can be addressed and specifically listing which partially compliant '
            'or unevaluated items require additional information or clarification before final submission.'
        ),
        'missing_requirements': (
            'CASE 3 (Missing Requirements / Information): Write a professional email clearly identifying the missing '
            'document details, unaddressed or non-compliant requirements, and requesting the needed information or '
            'confirming internal placeholders that must be filled in before preparing the final bid.'
        ),
        'clarification_needed': (
            'CASE 4 (Clarification Needed): Write a professional clarification request email containing specific, '
            'numbered questions derived directly from the requirements marked Clarification Required (and their remarks).'
        ),
    }[situation]

    condensed_matrix = [
        {
            'id': item.get('req_code', ''),
            'category': item.get('category', ''),
            'requirement': item.get('customer_requirement', '')[:300],
            'status': item.get('status', 'Not Evaluated'),
            'company_response': item.get('company_response', '')[:250],
            'remarks': item.get('remarks', '')[:250],
        }
        for item in matrix_items[:25]
    ]

    extracted_highlights = {
        'deadlines': [d for a in analyses for d in a.get('submission_deadlines', [])][:8],
        'certifications': [c for a in analyses for c in a.get('certification_requirements', [])][:8],
        'technical': [t for a in analyses for t in a.get('technical_requirements', [])][:8],
        'commercial': [c for a in analyses for c in a.get('commercial_requirements', [])][:8],
        'delivery': [d for a in analyses for d in a.get('delivery_requirements', [])][:8],
    }

    payload = {
        'workspace': {
            'workspace_name': workspace.get('title', ''),
            'company_name': workspace.get('customer', '') or '[INSERT COMPANY NAME]',
            'company_website': workspace.get('company_website', ''),
            'contact_person': workspace.get('contact_person', '') or '[INSERT CONTACT NAME]',
            'contact_email': workspace.get('contact_email', ''),
            'document_type': workspace.get('event_type', 'RFP'),
            'reference_number': workspace.get('reference_number', '') or '[INSERT REFERENCE NUMBER]',
            'submission_deadline': workspace.get('due_date', '') or '[INSERT DEADLINE]',
            'project_description': (workspace.get('project_description') or '')[:800],
        },
        'compliance_summary': summary,
        'compliance_matrix': condensed_matrix,
        'extracted_highlights': extracted_highlights,
        'missing_information': missing_info,
    }

    task = (
        f'{case_instructions}\n'
        'STRICT RULES:\n'
        '1. Use ONLY the workspace details, extracted requirements, and compliance matrix supplied in the JSON.\n'
        '2. NEVER invent prices, certifications, delivery dates, SLAs, or technical capabilities not present in the data.\n'
        '3. If information is missing (such as contact name, reference number, pricing, or unverified requirements), '
        'explicitly state that it needs to be filled in or use clear [TO FILL IN: ...] placeholders.\n'
        '4. Address the recipient professionally with a clear Subject line and structured Body.'
    )

    result = model.generate(EmailDraftOutput, task, payload)
    combined_missing = _dedupe_strings([*missing_info, *result.missing_fields_noted])
    return {
        'recipient': (workspace.get('contact_email') or '').strip(),
        'subject': result.subject.strip(),
        'body': result.body.strip(),
        'situation_case': situation,
        'situation_label': CASE_LABELS[situation],
        'missing_info': combined_missing,
        'model': getattr(model, 'model', 'ollama'),
    }
