import type { WaitNode } from "#src/api/approval-workflow";
import { NodeType } from "#src/api/approval-workflow";
import { resolveApproverNames } from "#src/components/approval-flow-graph/user-names";
import { ApprovalPanel, ParallelPanel } from "#src/pages/approval/workflow-designer/inspector/panels";
import { createDesignerStore, DesignerStoreContext, useDesigner } from "#src/pages/approval/workflow-designer/store/designer.store";
import { App, Button, theme } from "antd";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { hasApprovers } from "../lib/flow-edits";

interface StepConfigPanelProps {
	/** Cấu hình ban đầu của bước (đổi bước / mở lại thì component được dựng lại qua `key`) */
	node: WaitNode
	onApply: (node: WaitNode) => void
	onCancel: () => void
}

/**
 * Cấu hình đầy đủ một bước duyệt như inspector màn thiết kế (người duyệt, SLA, khi quá hạn, tùy chọn, thông báo).
 * Dùng store riêng của màn thiết kế chứa đúng một node; "Áp dụng" mới ghi vào phần sửa luồng của tờ trình.
 */
export function StepConfigPanel({ node, onApply, onCancel }: StepConfigPanelProps) {
	const [store] = useState(() => {
		const created = createDesignerStore();
		created.getState().load({ nodes: [node], edges: [], layout: { [node.id]: { x: 0, y: 0 } } });
		return created;
	});

	// Tên người / nhóm / phòng ban đang được chọn để các ô chọn hiện đúng tên
	useEffect(() => {
		let cancelled = false;
		resolveApproverNames({ nodes: [node], edges: [], layout: {} }).then((names) => {
			if (!cancelled)
				store.getState().setUserNames(names);
		});
		return () => {
			cancelled = true;
		};
	}, [node, store]);

	return (
		<DesignerStoreContext value={store}>
			<PanelBody onApply={onApply} onCancel={onCancel} />
		</DesignerStoreContext>
	);
}

function PanelBody({ onApply, onCancel }: Omit<StepConfigPanelProps, "node">) {
	const { t } = useTranslation();
	const { message } = App.useApp();
	const { token } = theme.useToken();
	const current = useDesigner(s => s.nodes[0]?.data.node) as WaitNode | undefined;
	if (!current)
		return null;

	const apply = () => {
		if (!hasApprovers(current)) {
			message.error(t("approval.flowEdit.approversRequired"));
			return;
		}
		onApply(current);
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="min-h-0 flex-1 overflow-y-auto pr-1">
				{current.type === NodeType.Approval
					? <ApprovalPanel node={current} disabled={false} forRequester />
					: <ParallelPanel node={current} disabled={false} forRequester />}
			</div>
			<div className="flex gap-2 pt-3" style={{ borderTop: `1px solid ${token.colorSplit}` }}>
				<Button onClick={onCancel}>{t("common.cancel")}</Button>
				<Button type="primary" className="flex-1" onClick={apply}>{t("approval.flowEdit.apply")}</Button>
			</div>
		</div>
	);
}
