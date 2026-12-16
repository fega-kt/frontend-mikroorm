import type { FlowEdits } from "#src/api/approval-request";
import type { Approver, ParallelNode, WaitNode } from "#src/api/approval-workflow";
import { ApproverType, DEFAULT_STEP_OPTIONS, NodeType, OverdueAction, ParallelMode } from "#src/api/approval-workflow";
import i18next from "i18next";

/** Người duyệt người trình chọn ở modal "Đổi người duyệt" (bước gốc chỉ cho đổi người duyệt) */
export interface StepInput {
	name: string
	principalIds: string[]
	mode: ParallelMode
}

export const emptyFlowEdits = (versionId: string): FlowEdits => ({ versionId, added: [], removed: [], changes: [] });

export function hasFlowEdits(edits: FlowEdits | null | undefined): edits is FlowEdits {
	return !!edits && (edits.added.length > 0 || edits.removed.length > 0 || edits.changes.length > 0);
}

/** Bước mới người trình thêm (id custom_xxx — backend kiểm tiền tố), cấu hình mặc định như màn thiết kế */
export function createCustomStep(type: NodeType.Approval | NodeType.Parallel): WaitNode {
	const id = `custom_${Math.random().toString(36).slice(2, 10)}`;
	const base = {
		id,
		name: i18next.t(`workflowDesigner.defaultNames.${type}`),
		slaHours: 24,
		onOverdue: OverdueAction.Remind,
		options: { ...DEFAULT_STEP_OPTIONS },
	};
	return type === NodeType.Approval
		? { ...base, type, approver: null }
		: { ...base, type, mode: ParallelMode.All, approvers: [] };
}

/** Bước có đủ người duyệt chưa (kiểm nhanh trước khi áp dụng; backend kiểm đầy đủ) */
export function hasApprovers(node: WaitNode) {
	return node.type === NodeType.Approval ? !!node.approver : node.approvers.length > 0;
}

/** Thay người duyệt (người dùng / nhóm), giữ nguyên cấu hình khác; nhiều người trên bước thường → bước song song */
export function withPrincipals(node: WaitNode, input: StepInput): WaitNode {
	const approvers: Approver[] = input.principalIds.map(principalId => ({ type: ApproverType.Principal, principalId }));
	const mode = approvers.length > 1 ? input.mode : ParallelMode.All;
	if (approvers.length === 1 && node.type === NodeType.Approval)
		return { ...node, approver: approvers[0] };
	const { id, name, slaHours, onOverdue, options, notifications } = node;
	const parallel: ParallelNode = { id, name, type: NodeType.Parallel, mode, approvers, slaHours, onOverdue, options, notifications };
	return parallel;
}

/** Chèn bước mới ngay sau node `after` (bắt đầu / bước duyệt) */
export function addStep(edits: FlowEdits, after: string, node: WaitNode): FlowEdits {
	return { ...edits, added: [...edits.added, { id: node.id, after, node }] };
}

/** Sửa bước người trình đã thêm */
export function updateAddedStep(edits: FlowEdits, id: string, node: WaitNode): FlowEdits {
	return { ...edits, added: edits.added.map(step => (step.id === id ? { ...step, node: { ...node, id } } : step)) };
}

/** Sửa bước gốc (ghi đè lần sửa trước) */
export function changeStep(edits: FlowEdits, nodeId: string, node: WaitNode): FlowEdits {
	return { ...edits, changes: [...edits.changes.filter(change => change.nodeId !== nodeId), { nodeId, node: { ...node, id: nodeId } }] };
}

/** Bỏ phần sửa của bước gốc → cấu hình theo quy trình */
export function resetStep(edits: FlowEdits, nodeId: string): FlowEdits {
	return { ...edits, changes: edits.changes.filter(change => change.nodeId !== nodeId) };
}

/**
 * Xóa bước: bước tự thêm thì bỏ khỏi danh sách (bước chèn sau nó chuyển sang chèn sau vị trí của nó);
 * bước gốc thì ghi vào `removed` và bỏ phần sửa của bước đó.
 */
export function removeStep(edits: FlowEdits, nodeId: string): FlowEdits {
	const added = edits.added.find(step => step.id === nodeId);
	if (added) {
		return {
			...edits,
			added: edits.added
				.filter(step => step.id !== nodeId)
				.map(step => (step.after === nodeId ? { ...step, after: added.after } : step)),
		};
	}
	return {
		...edits,
		removed: edits.removed.includes(nodeId) ? edits.removed : [...edits.removed, nodeId],
		changes: edits.changes.filter(change => change.nodeId !== nodeId),
	};
}
