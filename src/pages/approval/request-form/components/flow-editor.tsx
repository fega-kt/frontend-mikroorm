import type { FlowEdits, PreviewFlowResult, PreviewFlowStep } from "#src/api/approval-request";
import type { WaitNode } from "#src/api/approval-workflow";
import type { FormField } from "#src/api/setting/request-type";
import type { StepInput } from "../lib/flow-edits";
import type { StepEditInitial } from "./step-edit-modal";
import { isWaitNode, NodeType, ParallelMode } from "#src/api/approval-workflow";
import { ApprovalFlowGraph } from "#src/components/approval-flow-graph";
import { PrincipalPicker } from "#src/components/principal-picker";
import { DeleteOutlined, EditOutlined, InfoCircleOutlined, PlusOutlined, UndoOutlined } from "@ant-design/icons";
import { Alert, Button, Dropdown, Empty, Popconfirm, Skeleton, Tag, theme, Tooltip, Typography } from "antd";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
	addStep,
	changeStep,
	createCustomStep,
	emptyFlowEdits,
	hasFlowEdits,
	removeStep,
	resetStep,
	updateAddedStep,
	withPrincipals,
} from "../lib/flow-edits";
import { StepConfigPanel } from "./step-config-panel";
import { StepEditModal } from "./step-edit-modal";

const { Text } = Typography;

const PANEL_HEIGHT = 600;

interface FlowEditorProps {
	preview?: PreviewFlowResult | null
	loading?: boolean
	/** Trường form của loại tờ trình — hiện nhãn trong điều kiện rẽ nhánh */
	fields?: FormField[]
	/** Phiếu sửa được: truyền vào thì quy trình cho phép là người trình sửa luồng ngay trên sơ đồ */
	edit?: {
		value: FlowEdits | null
		onChange: (value: FlowEdits | null) => void
	}
}

/** Bước mới đang cấu hình ở cột phải, chưa áp dụng */
interface Adding { after: string, node: WaitNode }

/** Tab "Sơ đồ tiến trình" của tờ trình đang soạn: sơ đồ luồng sẽ chạy + cột phải cấu hình bước đang chọn như màn thiết kế */
export function FlowEditor({ preview, loading, fields, edit }: FlowEditorProps) {
	const { t } = useTranslation();
	const { token } = theme.useToken();
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [adding, setAdding] = useState<Adding | null>(null);
	// Tăng để dựng lại form cấu hình (hủy / áp dụng / chọn bước khác)
	const [panelVersion, setPanelVersion] = useState(0);
	const [approverEdit, setApproverEdit] = useState<{ node: WaitNode, initial: StepEditInitial } | null>(null);

	if (loading && !preview)
		return <Skeleton active paragraph={{ rows: 8 }} title={false} />;
	if (!preview?.workflow || !preview.definition)
		return <Empty className="py-10" description={t("approval.messages.noWorkflow")} />;

	const { definition, workflow } = preview;
	const versionId = workflow.versionId;
	const canEdit = !!edit && !!workflow.allowRequesterEdit && !!versionId && !preview.editsStale;
	const edits = edit?.value ?? null;
	const added = new Set((edits?.added ?? []).map(step => step.id));
	const changed = new Set((edits?.changes ?? []).map(change => change.nodeId));

	const apply = (fn: (current: FlowEdits) => FlowEdits) => {
		if (!edit || !versionId)
			return;
		const next = fn(edits ?? emptyFlowEdits(versionId));
		edit.onChange(hasFlowEdits(next) ? next : null);
	};
	const select = (id: string | null) => {
		setAdding(null);
		setSelectedId(id);
		setPanelVersion(v => v + 1);
	};
	const startAdding = (after: string, type: NodeType.Approval | NodeType.Parallel) => {
		setSelectedId(null);
		setAdding({ after, node: createCustomStep(type) });
		setPanelVersion(v => v + 1);
	};

	// Bước đang chọn: node trong luồng + người duyệt nếu nằm trên nhánh tờ trình đi qua
	const node = selectedId ? definition.nodes.find(n => n.id === selectedId) : undefined;
	const waitNode = node && isWaitNode(node) ? node : undefined;
	const step: PreviewFlowStep | undefined = waitNode ? preview.steps.find(s => s.nodeId === waitNode.id) : undefined;
	const custom = !!waitNode && added.has(waitNode.id);
	const canConfig = canEdit && !!waitNode && (custom || !!waitNode.options.requesterCanEditConfig);
	const canChangeApprover = canEdit && !!waitNode && !canConfig && !!waitNode.options.requesterCanChangeApprover;
	const canRemove = canEdit && !!waitNode && (custom || !!waitNode.options.requesterCanRemove);
	const stepName = (n: WaitNode) => n.name || t(`workflowDesigner.nodeTypes.${n.type}`);

	const applyConfig = (next: WaitNode) => {
		if (!waitNode)
			return;
		apply(current => (custom ? updateAddedStep(current, waitNode.id, next) : changeStep(current, waitNode.id, next)));
		setPanelVersion(v => v + 1);
	};

	const submitApprovers = (input: StepInput) => {
		if (!approverEdit)
			return;
		const target = approverEdit.node;
		apply(current => changeStep(current, target.id, withPrincipals(target, input)));
		setApproverEdit(null);
	};

	/** Thêm bước: chọn loại như palette màn thiết kế */
	const addMenu = (after: string, button: React.ReactNode) => (
		<Dropdown
			trigger={["click"]}
			menu={{
				items: [NodeType.Approval, NodeType.Parallel].map(type => ({ key: type, label: t(`workflowDesigner.nodeTypes.${type}`) })),
				onClick: ({ key }) => startAdding(after, key as NodeType.Approval | NodeType.Parallel),
			}}
		>
			{button}
		</Dropdown>
	);

	const addAfterButton = (
		<Tooltip title={t("approval.flowEdit.addAfter")}>
			<Button type="text" size="small" icon={<PlusOutlined />} aria-label={t("approval.flowEdit.addAfter")} />
		</Tooltip>
	);

	const approverList = () => (
		step
			? (
				<div className="flex flex-col gap-1">
					{step.approvers.length
						? step.approvers.map(approver => <PrincipalPicker key={approver.id} readonly size="small" principal={approver} className="!min-h-0" />)
						: <Text type="danger" className="text-xs">{t("approval.flow.noApprover")}</Text>}
					{step.approvers.length > 1 && waitNode && (
						<Text type="secondary" className="text-xs">
							{t(waitNode.type === NodeType.Parallel && waitNode.mode === ParallelMode.Any ? "approval.flowEdit.modeAny" : "approval.flowEdit.modeAll")}
						</Text>
					)}
				</div>
			)
			: <Text type="secondary" className="text-xs">{t("approval.flowEdit.offPath")}</Text>
	);

	const panel = () => {
		if (adding) {
			return (
				<>
					<div className="mb-3">
						<Tag color="blue" className="!m-0 mb-1">{t("approval.flowEdit.custom")}</Tag>
						<div className="text-base font-semibold">{t("approval.flowEdit.addTitle")}</div>
					</div>
					<StepConfigPanel
						key={`add-${panelVersion}`}
						node={adding.node}
						onCancel={() => select(null)}
						onApply={(next) => {
							apply(current => addStep(current, adding.after, next));
							select(next.id);
						}}
					/>
				</>
			);
		}
		if (!node) {
			return (
				<div className="flex flex-col items-center gap-2 py-8 text-center">
					<InfoCircleOutlined style={{ fontSize: 22, color: token.colorTextTertiary }} />
					<Text type="secondary">{t(canEdit ? "approval.flowEdit.selectStep" : "approval.flowEdit.selectStepView")}</Text>
				</div>
			);
		}
		if (!waitNode)
			return <Text type="secondary">{t("approval.flowEdit.notApprovalStep")}</Text>;
		const name = stepName(waitNode);
		return (
			<>
				<div className="mb-3 flex items-start justify-between gap-2">
					<div className="min-w-0">
						<div className="text-base font-semibold">{name}</div>
						<div className="mt-1 flex flex-wrap gap-1">
							{custom && <Tag color="blue" className="!m-0">{t("approval.flowEdit.custom")}</Tag>}
							{changed.has(waitNode.id) && <Tag color="orange" className="!m-0">{t("approval.flowEdit.changed")}</Tag>}
							{step?.skipped && <Tag className="!m-0">{t("approval.flow.skipped")}</Tag>}
						</div>
					</div>
					{canEdit && (
						<span className="flex shrink-0 items-center">
							{changed.has(waitNode.id) && (
								<Tooltip title={t("approval.flowEdit.resetStep")}>
									<Button
										type="text"
										size="small"
										icon={<UndoOutlined />}
										aria-label={t("approval.flowEdit.resetStep")}
										onClick={() => {
											apply(current => resetStep(current, waitNode.id));
											setPanelVersion(v => v + 1);
										}}
									/>
								</Tooltip>
							)}
							{addMenu(waitNode.id, addAfterButton)}
							{canRemove && (
								<Popconfirm
									title={t("approval.flowEdit.removeConfirm", { name })}
									onConfirm={() => {
										apply(current => removeStep(current, waitNode.id));
										select(null);
									}}
								>
									<Tooltip title={t("approval.flowEdit.removeStep")}>
										<Button type="text" size="small" danger icon={<DeleteOutlined />} aria-label={t("approval.flowEdit.removeStep")} />
									</Tooltip>
								</Popconfirm>
							)}
						</span>
					)}
				</div>
				{canConfig
					? (
						<StepConfigPanel
							key={`${waitNode.id}-${panelVersion}`}
							node={waitNode}
							onCancel={() => setPanelVersion(v => v + 1)}
							onApply={applyConfig}
						/>
					)
					: (
						<div className="flex flex-col gap-3">
							<div>
								<Text type="secondary" className="mb-1 block text-xs">{t("approval.flowEdit.approvers")}</Text>
								{approverList()}
							</div>
							{canChangeApprover && (
								<Button
									icon={<EditOutlined />}
									block
									onClick={() => setApproverEdit({
										node: waitNode,
										initial: { name, approvers: step?.approvers ?? [], mode: waitNode.type === NodeType.Parallel ? waitNode.mode : ParallelMode.All },
									})}
								>
									{t("approval.flowEdit.editStep")}
								</Button>
							)}
							{canEdit && !canChangeApprover && !canRemove && <Text type="secondary" className="text-xs">{t("approval.flowEdit.locked")}</Text>}
						</div>
					)}
			</>
		);
	};

	const errorNode = preview.editError?.nodeId ? definition.nodes.find(n => n.id === preview.editError?.nodeId) : undefined;
	const startNodeId = preview.startNodeId;
	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<Text type="secondary" className="text-xs">
					{t("approval.flow.workflow", { name: workflow.name, version: workflow.version })}
				</Text>
				{canEdit && (
					<div className="flex flex-wrap gap-2">
						{startNodeId && addMenu(startNodeId, <Button size="small" icon={<PlusOutlined />}>{t("approval.flowEdit.addFirst")}</Button>)}
						{hasFlowEdits(edits) && (
							<Popconfirm
								title={t("approval.flowEdit.resetAllConfirm")}
								onConfirm={() => {
									edit?.onChange(null);
									select(null);
								}}
							>
								<Button size="small" icon={<UndoOutlined />}>{t("approval.flowEdit.resetAll")}</Button>
							</Popconfirm>
						)}
					</div>
				)}
			</div>
			{canEdit && <Alert type="info" showIcon message={t("approval.flowEdit.saveHint")} />}
			{preview.editError && (
				<Alert
					type="error"
					showIcon
					message={preview.editError.detail
						? t("approval.flowEdit.invalidStep", {
							name: errorNode && isWaitNode(errorNode) ? stepName(errorNode) : (preview.editError.nodeId ?? ""),
							reason: t(`workflowDesigner.errors.${preview.editError.detail}`, { defaultValue: preview.editError.detail }),
						})
						: t("approval.flowEdit.invalid")}
				/>
			)}
			<div className="flex flex-wrap items-stretch gap-4" style={{ opacity: loading ? 0.6 : 1 }}>
				<div className="min-w-0" style={{ flex: "999 1 480px" }}>
					<ApprovalFlowGraph definition={definition} fields={fields} height={PANEL_HEIGHT} onNodeClick={select} />
				</div>
				<aside
					className="flex flex-col rounded-lg p-4"
					style={{ flex: "1 1 340px", maxWidth: 420, height: PANEL_HEIGHT, border: `1px solid ${token.colorBorderSecondary}`, background: token.colorBgContainer }}
				>
					{panel()}
				</aside>
			</div>
			{canEdit && (
				<StepEditModal
					open={!!approverEdit}
					title={t("approval.flowEdit.editStep")}
					nameEditable={false}
					initial={approverEdit?.initial}
					onCancel={() => setApproverEdit(null)}
					onSubmit={submitApprovers}
				/>
			)}
		</div>
	);
}
