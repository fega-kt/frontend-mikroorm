import type { PreviewFlowApprover } from "#src/api/approval-request";
import type { StepInput } from "../lib/flow-edits";
import { ParallelMode } from "#src/api/approval-workflow";
import { PrincipalPicker } from "#src/components/principal-picker";
import { Form, Input, Modal, Radio } from "antd";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";

export interface StepEditInitial {
	name?: string
	approvers: PreviewFlowApprover[]
	mode?: ParallelMode
}

interface StepEditModalProps {
	open: boolean
	/** Thêm bước mới / sửa bước */
	title: string
	/** Bước gốc của quy trình: chỉ đổi người duyệt, không đổi tên */
	nameEditable: boolean
	initial?: StepEditInitial
	onCancel: () => void
	onSubmit: (input: StepInput) => void
}

interface FormValues {
	name: string
	/** PrincipalPicker giữ object principal ({ id, name… }) */
	approvers: { id: string }[]
	mode: ParallelMode
}

/** Nhập tên bước, người duyệt (người dùng / nhóm, chọn nhiều được) và kiểu duyệt khi nhiều người */
export function StepEditModal({ open, title, nameEditable, initial, onCancel, onSubmit }: StepEditModalProps) {
	const { t } = useTranslation();
	const [form] = Form.useForm<FormValues>();
	const approvers = Form.useWatch("approvers", form) ?? [];

	useEffect(() => {
		if (!open)
			return;
		form.resetFields();
		form.setFieldsValue({
			name: initial?.name ?? "",
			approvers: initial?.approvers ?? [],
			mode: initial?.mode ?? ParallelMode.All,
		});
	}, [open, initial, form]);

	const submit = async () => {
		const values = await form.validateFields();
		onSubmit({
			name: values.name ?? initial?.name ?? "",
			principalIds: [...new Set(values.approvers.map(item => item.id))],
			mode: values.mode ?? ParallelMode.All,
		});
	};

	return (
		<Modal open={open} title={title} onCancel={onCancel} onOk={submit} okText={t("common.confirm")} destroyOnHidden width={480}>
			<Form form={form} layout="vertical" className="pt-2" preserve={false}>
				<Form.Item
					name="name"
					label={t("approval.flowEdit.stepName")}
					rules={nameEditable ? [{ required: true, whitespace: true, message: t("approval.flowEdit.stepNameRequired") }] : undefined}
				>
					<Input maxLength={255} disabled={!nameEditable} placeholder={t("approval.flowEdit.stepNamePlaceholder")} />
				</Form.Item>
				<Form.Item
					name="approvers"
					label={t("approval.flowEdit.approvers")}
					rules={[{ required: true, type: "array", min: 1, message: t("approval.flowEdit.approversRequired") }]}
				>
					<PrincipalPicker mode="multiple" />
				</Form.Item>
				{approvers.length > 1 && (
					<Form.Item name="mode" label={t("approval.flowEdit.mode")}>
						<Radio.Group
							options={[
								{ value: ParallelMode.All, label: t("approval.flowEdit.modeAll") },
								{ value: ParallelMode.Any, label: t("approval.flowEdit.modeAny") },
							]}
						/>
					</Form.Item>
				)}
			</Form>
		</Modal>
	);
}
