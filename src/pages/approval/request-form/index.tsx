import type { ApprovalRequestDetail, CreatableRequestType, FlowEdits, PreviewFlowResult, SignSlot } from "#src/api/approval-request";
import type { AttachmentEntity } from "#src/api/attachment";
import type { AttachmentConfig } from "#src/api/setting/request-type/types";
import type { AttachmentUploadRef } from "#src/components/attachment-upload";
import { ApprovalHistoryAction, ApprovalPriority, approvalRequestService, ApprovalRequestStatus } from "#src/api/approval-request";
import { isConvertibleToPdf } from "#src/api/file-view";
import { DEFAULT_ATTACHMENT_CONFIG } from "#src/api/setting/request-type/types";
import { BasicContent } from "#src/components/basic-content";
import { PeoplePicker } from "#src/components/people-picker";
import { approvalRequestPath } from "#src/router/extra-info";
import { useUserStore } from "#src/store/user";
import { ApartmentOutlined, CopyOutlined, EllipsisOutlined, FileTextOutlined, HistoryOutlined, InfoCircleOutlined, NodeIndexOutlined, SaveOutlined, SendOutlined } from "@ant-design/icons";
import { useDebounceFn, useRequest } from "ahooks";
import { Alert, App, Button, Descriptions, Dropdown, Form, Input, Radio, Result, Select, Tabs, Tag, theme, Typography } from "antd";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { useCloneRequest } from "../components/clone-request";
import { PayloadFormItems } from "../components/form-fields";
import { RequestFormSkeleton } from "../components/page-skeleton";
import { tabLabel } from "../components/tab-label";
import { checkFileBlock } from "../lib/files";
import { useLocalizedFields } from "../lib/form-i18n";
import { formValuesToPayload, PAYLOAD_FORM_LAYOUT, PAYLOAD_GRID_CLASS, payloadToFormValues } from "../lib/payload";
import { collectUserNames } from "../lib/progress";
import { PRIORITIES, PRIORITY_META } from "../lib/status";
import { HistoryTimeline } from "../request-detail/components/history-timeline";
import { FileBlock } from "./components/file-block";
import { FlowEditor } from "./components/flow-editor";
import { FlowPreview } from "./components/flow-preview";
import { NumberedCard } from "./components/numbered-card";
import { RequestHeaderMeta, ReturnedNotice } from "./components/request-status-info";
import { LockedRequestType, RequestTypePicker } from "./components/request-type-field";
import { SignSlotsModal } from "./components/sign-slots-modal";

const { Text, Title } = Typography;

/** Khóa nhóm của loại tờ trình; loại không thuộc nhóm nào dùng chung một khóa */
const NO_CATEGORY = "__none__";
const categoryKeyOf = (type: CreatableRequestType) => type.category?.id ?? NO_CATEGORY;

interface FormValues {
	/** Chỉ để lọc loại tờ trình (không gửi lên): tờ trình suy ra nhóm từ loại */
	category?: string
	requestType?: string
	priority: ApprovalPriority
	department?: string
	title: string
	payload: Record<string, any>
	documents: AttachmentEntity[]
	attachments: AttachmentEntity[]
}

/** Tạo tờ trình (/approval/requests/new) hoặc sửa tờ trình nháp / bị trả lại (/approval/requests/:id/edit) */
export default function ApprovalRequestForm({ id: idProp, initialDetail, onExit }: {
	/** Truyền khi nhúng trong trang chi tiết (chế độ sửa); mặc định lấy từ route */
	id?: string
	/** Dữ liệu phiếu trang chi tiết đã tải sẵn, dùng ngay để khỏi fetch lại */
	initialDetail?: ApprovalRequestDetail
	/** Có khi nhúng: Hủy / gửi duyệt xong thì thoát chế độ sửa thay vì điều hướng */
	onExit?: () => void
} = {}) {
	const { message } = App.useApp();
	const { t } = useTranslation();
	const { token } = theme.useToken();
	// Tiêu đề dính khi cuộn: mốc ngay trên tiêu đề ra khỏi vùng nhìn thấy → hiện viền dưới để tách khỏi nội dung
	const [headerSentinel, setHeaderSentinel] = useState<HTMLDivElement | null>(null);
	const [headerStuck, setHeaderStuck] = useState(false);
	useEffect(() => {
		if (!headerSentinel)
			return;
		const observer = new IntersectionObserver(([entry]) => setHeaderStuck(!entry.isIntersecting));
		observer.observe(headerSentinel);
		return () => observer.disconnect();
	}, [headerSentinel]);
	const navigate = useNavigate();
	const confirmClone = useCloneRequest();
	const params = useParams<{ id: string }>();
	const id = idProp ?? params.id;
	const [searchParams] = useSearchParams();
	const [form] = Form.useForm<FormValues>();
	const currentUser = useUserStore();

	// Loại tờ trình / đơn vị trình ít đổi: cache để mở lại form là có ngay, dữ liệu mới về thì cập nhật ngầm
	const { data: types, error: typesError } = useRequest(() => approvalRequestService.fetchRequestTypes(), { cacheKey: "approval-request-types", staleTime: 60_000 });
	const { data: unitList, error: unitsError } = useRequest(() => approvalRequestService.fetchSubmitUnits(), { cacheKey: "approval-submit-units", staleTime: 60_000 });
	const units = useMemo(() => unitList ?? [], [unitList]);
	// Nhúng trong trang chi tiết đã có sẵn dữ liệu thì không fetch lại
	const { data: fetchedDetail, error: detailError } = useRequest(() => approvalRequestService.fetchDetail(id!), { ready: !!id && !initialDetail, refreshDeps: [id] });
	// Bản vừa lưu của chính form (trạng thái, mã…) ưu tiên hơn dữ liệu tải ban đầu
	const [saved, setSaved] = useState<ApprovalRequestDetail>();
	const existing = saved ?? initialDetail ?? fetchedDetail;
	// Phiếu mới chưa có id: sinh sẵn để tệp upload vào đúng thư mục Attachments/{id}/... và dùng lại khi tạo phiếu
	const [draftId] = useState(() => crypto.randomUUID());
	const requestFileId = existing?.id ?? draftId;
	const loadError = !!(typesError || unitsError || detailError);
	const initializedFor = useRef<string>(undefined);
	const [saving, setSaving] = useState<"draft" | "submit" | null>(null);
	const [preview, setPreview] = useState<PreviewFlowResult | null>(null);
	const [previewLoading, setPreviewLoading] = useState(false);
	// Người trình sửa luồng duyệt (quy trình cho phép), lưu cùng phiếu. Chưa sửa trên form (undefined) → phần sửa đã lưu của phiếu
	const [flowEditsDraft, setFlowEdits] = useState<FlowEdits | null>();
	const [activeTab, setActiveTab] = useState("info");
	const flowEdits = flowEditsDraft === undefined ? (existing?.flowEdits ?? null) : flowEditsDraft;
	const documentsRef = useRef<AttachmentUploadRef>(null);
	const attachmentsRef = useRef<AttachmentUploadRef>(null);
	const [signSlotsOpen, setSignSlotsOpen] = useState(false);
	const [savingSlots, setSavingSlots] = useState(false);

	const categoryId = Form.useWatch("category", form);
	const requestTypeId = Form.useWatch("requestType", form);
	const priority = Form.useWatch("priority", form);
	const department = Form.useWatch("department", form);
	const payloadValues = Form.useWatch("payload", form);
	const documents = Form.useWatch("documents", form) ?? [];
	const attachments = Form.useWatch("attachments", form) ?? [];

	// Đổ dữ liệu vào form đúng một lần cho mỗi phiếu — dữ liệu cache làm mới ngầm sau đó không được ghi đè phần đang nhập
	useLayoutEffect(() => {
		const detail = initialDetail ?? fetchedDetail;
		if (!types || !unitList || (id && !detail))
			return;
		const key = id ?? "new";
		if (initializedFor.current === key)
			return;
		initializedFor.current = key;
		if (detail) {
			form.setFieldsValue({
				requestType: detail.requestType.id,
				priority: detail.priority,
				department: detail.department.id,
				title: detail.title,
				payload: payloadToFormValues(detail.requestType.formSchema, detail.payload),
				documents: detail.documents as AttachmentEntity[],
				attachments: detail.attachments as AttachmentEntity[],
			});
		}
		else {
			const preset = searchParams.get("type");
			const presetType = types.find(item => item.id === preset || item.code === preset);
			// Có loại chọn sẵn (link ?type=) thì lấy nhóm của nó; không thì chỉ có một nhóm mới tự chọn
			const categories = new Set(types.map(categoryKeyOf));
			const category = presetType ? categoryKeyOf(presetType) : categories.size === 1 ? [...categories][0] : undefined;
			const inCategory = types.filter(item => categoryKeyOf(item) === category);
			form.setFieldsValue({
				category,
				requestType: presetType?.id ?? (inCategory.length === 1 ? inCategory[0].id : undefined),
				department: unitList.find(u => u.isOwn)?.id,
			});
		}
	}, [id, form, searchParams, types, unitList, initialDetail, fetchedDetail]);

	/** Nhóm tờ trình = danh mục của loại tờ trình (loại không thuộc nhóm nào gom vào "Khác") */
	const categoryOptions = useMemo(() => {
		const map = new Map<string, string>();
		for (const item of types ?? [])
			map.set(categoryKeyOf(item), item.category?.name ?? t("approval.form.otherCategory"));
		return [...map].map(([value, label]) => ({ value, label }));
	}, [types, t]);
	const typesInCategory = useMemo(() => (types ?? []).filter(item => categoryKeyOf(item) === categoryId), [types, categoryId]);

	/** Đổi nhóm: bỏ loại đã chọn; nhóm chỉ có một loại thì tự chọn luôn */
	const changeCategory = (value: string) => {
		const inCategory = (types ?? []).filter(item => categoryKeyOf(item) === value);
		form.setFieldsValue({ requestType: inCategory.length === 1 ? inCategory[0].id : undefined, payload: {} });
	};

	/** Loại tờ trình (bản trong danh sách tạo được) của phiếu đang sửa — để có tiền tố mã và nhóm; loại đã ngừng dùng thì không có */
	const existingType = useMemo(() => (existing ? types?.find(item => item.id === existing.requestType.id) : undefined), [existing, types]);

	const selectedType = useMemo(() => {
		if (existing)
			return { ...existing.requestType, hasWorkflow: types?.find(item => item.id === existing.requestType.id)?.hasWorkflow ?? true };
		return types?.find(item => item.id === requestTypeId);
	}, [existing, types, requestTypeId]);
	const fields = selectedType?.formSchema ?? [];
	// Chỉ để hiển thị: mã trường (payload) không đổi theo ngôn ngữ
	const displayFields = useLocalizedFields(selectedType?.formId, fields);
	const fileConfig: AttachmentConfig = selectedType?.attachmentConfig ?? DEFAULT_ATTACHMENT_CONFIG;
	const editable = !existing || [ApprovalRequestStatus.Draft, ApprovalRequestStatus.Returned].includes(existing.status);
	const lastReturn = existing?.status === ApprovalRequestStatus.Returned
		? [...existing.histories].reverse().find(h => h.action === ApprovalHistoryAction.Return)
		: undefined;

	// Xem trước luồng: chạy lại khi đổi loại / đơn vị trình / dữ liệu form (trễ 500ms)
	const { run: refreshPreview } = useDebounceFn(async () => {
		if (!selectedType?.hasWorkflow) {
			setPreview(null);
			return;
		}
		setPreviewLoading(true);
		try {
			const result = await approvalRequestService.fetchPreview({
				requestType: selectedType.id,
				department,
				payload: formValuesToPayload(fields, form.getFieldValue("payload") ?? {}),
				request: existing?.id,
				flowEdits,
			});
			setPreview(result);
			// Phần sửa luồng làm trên quy trình / phiên bản khác (đổi đơn vị trình, quy trình vừa phát hành bản mới…): bỏ, người trình sửa lại
			if (result.editsStale && flowEdits) {
				setFlowEdits(null);
				message.warning(t("approval.flowEdit.stale"));
			}
		}
		catch {
			setPreview(null);
		}
		finally {
			setPreviewLoading(false);
		}
	}, { wait: 500 });
	useEffect(() => {
		refreshPreview();
	}, [selectedType?.id, department, payloadValues, flowEdits, refreshPreview]);

	// Đặt sẵn vị trí ký: các bước bắt buộc ký của luồng dự kiến + văn bản PDF đã lưu của tờ trình (tệp mới chọn chưa lên storage thì chưa xem được)
	const signingSteps = useMemo(
		() => (preview?.steps ?? [])
			.filter(step => step.requireSignature && !step.skipped)
			.map(step => ({ nodeId: step.nodeId, name: step.name || t(`workflowDesigner.nodeTypes.${step.type}`), approvers: step.approvers })),
		[preview, t],
	);
	const signableDocuments = useMemo(
		() => (existing?.documents ?? []).filter(file => file.filename.toLowerCase().endsWith(".pdf") || isConvertibleToPdf(file.filename)),
		[existing],
	);
	const placedSlots = (existing?.signSlots ?? []).filter(slot => signingSteps.some(step => step.nodeId === slot.nodeId)).length;

	const saveSignSlots = async (slots: SignSlot[]) => {
		if (!existing)
			return;
		setSavingSlots(true);
		try {
			await approvalRequestService.fetchUpdate(existing.id, { signSlots: slots });
			setSaved(await approvalRequestService.fetchDetail(existing.id));
			message.success(t("approval.signSlots.saved"));
			setSignSlotsOpen(false);
		}
		catch {
			// lỗi API đã được interceptor báo
		}
		finally {
			setSavingSlots(false);
		}
	};

	const save = async (submit: boolean) => {
		const values = await form.validateFields();
		setSaving(submit ? "submit" : "draft");
		try {
			// Tệp chỉ được tải lên lúc này (chế độ manual) — bấm Hủy / đóng trang thì không có tệp nào lên storage
			const files = {
				documents: fileConfig.documents.enabled ? (await documentsRef.current?.sync()) ?? values.documents ?? [] : [],
				attachments: fileConfig.attachments.enabled ? (await attachmentsRef.current?.sync()) ?? values.attachments ?? [] : [],
			};
			// Tệp bắt buộc / giới hạn số tệp kiểm cả khi lưu nháp, giống các trường bắt buộc của form (backend kiểm lại khi gửi)
			for (const block of ["documents", "attachments"] as const) {
				const error = checkFileBlock(fileConfig[block], files[block]);
				if (error) {
					message.error(`${t(`approval.files.${block}`)}: ${t(`approval.files.errors.${error.code}`, error)}`);
					return;
				}
			}
			const body = {
				title: values.title,
				payload: formValuesToPayload(fields, values.payload),
				priority: values.priority,
				department: values.department,
				documents: files.documents.map(a => a.id),
				attachments: files.attachments.map(a => a.id),
				flowEdits,
			};
			let requestId = existing?.id;
			if (requestId) {
				await approvalRequestService.fetchUpdate(requestId, body);
				if (submit)
					await approvalRequestService.fetchSubmit(requestId);
			}
			else {
				requestId = (await approvalRequestService.fetchCreate({ ...body, id: draftId, requestType: selectedType!.id, category: values.category!, submit })).id;
			}
			message.success(t(submit ? "approval.messages.submitted" : "approval.messages.saved"));
			if (submit) {
				if (onExit)
					onExit();
				else
					navigate(approvalRequestPath.detail(requestId), { replace: true });
			}
			else if (existing) {
				// Lưu nháp: ở lại form để sửa tiếp nhiều lần, chỉ làm mới thông tin phiếu (trạng thái, mã…)
				setSaved(await approvalRequestService.fetchDetail(requestId));
			}
			else {
				// Phiếu vừa được tạo: chuyển sang màn sửa của chính nó để các lần lưu sau là cập nhật
				navigate(approvalRequestPath.detail(requestId), { replace: true });
			}
		}
		catch {
			// lỗi upload / API đã được báo (AttachmentUpload hoặc interceptor)
		}
		finally {
			setSaving(null);
		}
	};

	if (loadError)
		return <Result status="404" subTitle={t("approval.messages.notFound")} />;
	// Chờ đủ dữ liệu và đã đổ vào form (existing có sau effect) để không nháy form trống
	if (!types || !unitList || (id && !existing))
		return <RequestFormSkeleton />;

	const unitName = units.find(u => u.id === department)?.name ?? existing?.department.name;
	const card = { background: token.colorBgContainer, border: `1px solid ${token.colorBorderSecondary}`, borderRadius: token.borderRadiusLG };

	return (
		<BasicContent>
			<Form<FormValues>
				form={form}
				layout={PAYLOAD_FORM_LAYOUT}
				disabled={!editable}
				initialValues={{ priority: ApprovalPriority.Normal, payload: {}, documents: [], attachments: [] }}
				className="flex flex-col gap-5"
			>
				{/* Mốc để biết tiêu đề đã dính lên trên chưa (hết nhìn thấy mốc = đang dính) */}
				<div ref={setHeaderSentinel} className="-mb-5 h-0" />
				{/* Tiêu đề trang + hành động — dính trên cùng khi cuộn; nền trùng nền trang để che nội dung cuộn qua */}
				<div
					className="sticky top-0 z-10 -mx-4 -mt-4 flex flex-wrap items-center justify-between gap-4 px-4 pb-3 pt-4"
					style={{
						background: token.colorBgLayout,
						borderBottom: `1px solid ${headerStuck ? token.colorSplit : "transparent"}`,
					}}
				>
					<div className="flex flex-col gap-1">
						<Title level={3} className="!m-0">{t(existing ? "approval.form.editTitle" : "approval.form.createTitle")}</Title>
						<RequestHeaderMeta request={existing} />

					</div>
					<div className="flex flex-wrap gap-2">
						<Button disabled={false} onClick={() => (onExit ? onExit() : navigate(-1))}>{t("common.cancel")}</Button>
						{editable && (
							<>
								<Button icon={<SaveOutlined />} loading={saving === "draft"} disabled={!!saving || !selectedType} onClick={() => save(false)}>
									{t("approval.actions.saveDraft")}
								</Button>
								<Button
									type="primary"
									icon={<SendOutlined />}
									loading={saving === "submit"}
									disabled={!!saving || !selectedType?.hasWorkflow}
									onClick={() => save(true)}
								>
									{t(existing?.status === ApprovalRequestStatus.Returned ? "approval.actions.resubmit" : "approval.form.submit")}
								</Button>
							</>
						)}
						{/* Nhân bản lấy bản đã lưu: nhắc các thay đổi đang soạn (chưa lưu) không được sao chép */}
						{existing?.permissions.canClone && (
							<Dropdown
								trigger={["click"]}
								placement="bottomRight"
								disabled={!!saving}
								menu={{
									items: [{
										key: "clone",
										icon: <CopyOutlined />,
										label: t("approval.actions.clone"),
										onClick: () => confirmClone(existing, { unsaved: editable }),
									}],
								}}
							>
								<Button disabled={!!saving} icon={<EllipsisOutlined />} />
							</Dropdown>
						)}
					</div>
				</div>

				{!existing && !types.length && <Alert type="info" showIcon message={t("approval.messages.noRequestTypes")} />}

				{/* Tab theo chế độ: sửa có Thông tin (form + tệp + luồng dự kiến) · Lịch sử; tạo mới chỉ có một nội dung nên ẩn thanh tab */}
				<Tabs
					activeKey={activeTab}
					onChange={setActiveTab}
					renderTabBar={existing ? undefined : () => <span />}
					tabBarStyle={{ margin: 0 }}
					items={[
						{
							key: "info",
							label: tabLabel(<FileTextOutlined />, t("approval.detail.info")),
							children: (
								<div className="flex flex-wrap items-start gap-5 pt-1">
									{/* Cột trái: form */}
									<div className="flex min-w-0 flex-col gap-5" style={{ flex: "999 1 560px" }}>
										<NumberedCard
											index={1}
											title={t("approval.form.general")}
											extra={(
												<span>
													{t("approval.form.requiredHintPrefix")}
													<span style={{ color: token.colorError }}> * </span>
													{t("approval.form.requiredHintSuffix")}
												</span>
											)}
										>
											{/* Mã / ngày tạo / cập nhật nằm ở header trang; trong thẻ chỉ giữ việc cần làm (bị trả lại) */}
											{lastReturn && <div className="mb-6"><ReturnedNotice item={lastReturn} /></div>}
											<div className="grid grid-cols-1 gap-x-5 md:grid-cols-2">
												{/* Nhóm + loại lên đầu: nội dung tờ trình và luồng duyệt đi theo loại; sửa tờ trình thì khóa (biểu mẫu đã gắn với tờ trình) */}
												{existing
													? (
														<>
															<Form.Item label={t("approval.form.category")}>
																<Input disabled value={existing.category?.name ?? "—"} />
															</Form.Item>
															<Form.Item label={t("approval.fields.requestType")}>
																<LockedRequestType
																	type={{ prefix: existingType?.prefix ?? "", code: existing.requestType.code, name: existing.requestType.name }}
																/>
															</Form.Item>
														</>
													)
													: (
														<>
															<Form.Item name="category" label={t("approval.form.category")} rules={[{ required: true, message: t("form.required") }]}>
																<Select options={categoryOptions} placeholder={t("common.pleaseSelect")} onChange={changeCategory} />
															</Form.Item>
															<Form.Item
																name="requestType"
																label={t("approval.fields.requestType")}
																rules={[{ required: true, message: t("form.required") }]}
															>
																<RequestTypePicker
																	types={typesInCategory}
																	disabled={!categoryId}
																	placeholder={categoryId ? undefined : t("approval.form.pickCategoryFirst")}
																	onSelectType={() => form.setFieldValue("payload", {})}
																/>
															</Form.Item>
														</>
													)}

												<Form.Item
													name="title"
													label={t("approval.fields.title")}
													className="md:col-span-2"
													rules={[{ required: true, whitespace: true, message: t("form.required") }]}
												>
													<Input maxLength={255} showCount placeholder={t("approval.form.titlePlaceholder")} />
												</Form.Item>

												<Form.Item
													name="priority"
													label={t("approval.form.priority")}
													className="md:col-span-2"
													tooltip={{ title: t("approval.form.priorityHint"), icon: <InfoCircleOutlined /> }}
													// Chỉ nhắc hệ quả khi đang chọn Khẩn
													extra={priority === ApprovalPriority.Urgent
														? <span style={{ color: token.colorWarningText }}>{t("approval.form.priorityHint")}</span>
														: undefined}
												>
													<Radio.Group className="!grid w-full grid-cols-2 gap-2 md:grid-cols-4">
														{PRIORITIES.map((value) => {
															const selected = priority === value;
															const color = PRIORITY_META[value].dot;
															return (
																<Radio
																	key={value}
																	value={value}
																	className="!m-0 flex h-8 items-center rounded-md px-3"
																	style={{
																		// Ô đang chọn mang màu của mức ưu tiên
																		border: selected ? `2px solid ${color}` : `1px solid ${token.colorBorder}`,
																		background: selected ? `${color}14` : undefined,
																		fontWeight: selected ? 600 : undefined,
																	}}
																>
																	<span className="inline-flex items-center gap-2">
																		<span className="h-2 w-2 rounded-full" style={{ background: color }} />
																		{t(`approval.priority.${value}`)}
																	</span>
																</Radio>
															);
														})}
													</Radio.Group>
												</Form.Item>

												<Form.Item
													name="department"
													label={t("approval.form.submitUnit")}
													rules={[{ required: true, message: t("form.required") }]}
													tooltip={{ title: t("approval.form.submitUnitHint"), icon: <InfoCircleOutlined /> }}
													// Chỉ cảnh báo khi sửa tờ trình và vừa đổi đơn vị trình
													extra={existing && department !== existing.department.id
														? <span style={{ color: token.colorWarningText }}>{t("approval.form.submitUnitChanged")}</span>
														: undefined}
												>
													<Select
														prefix={<ApartmentOutlined style={{ color: token.colorTextSecondary }} />}
														options={units.map(u => ({
															value: u.id,
															label: (
																<span className="flex items-center gap-2">
																	<span className="min-w-0 flex-1 truncate">{u.name}</span>
																	{u.isOwn && <Tag color="blue" variant="filled" className="m-0">{t("approval.form.ownUnitTag")}</Tag>}
																</span>
															),
														}))}
													/>
												</Form.Item>
												<Form.Item label={t("approval.form.submitter")}>
													<div
														className="flex h-8 items-center gap-2 rounded-md px-3"
														style={{ border: `1px solid ${token.colorBorderSecondary}`, background: token.colorFillQuaternary }}
													>
														<PeoplePicker readonly user={existing?.requester ?? currentUser} avatarSize={20} showEmail={false} className="!min-h-0 min-w-0 flex-1" />
														{(!existing || existing.requester.id === currentUser.id) && <Text type="secondary" className="text-xs">{t("approval.form.you")}</Text>}
													</div>
												</Form.Item>
											</div>
										</NumberedCard>

										<NumberedCard
											index={2}
											title={t("approval.form.content")}
											extra={selectedType && t("approval.form.contentHint", { name: selectedType.name })}
										>
											{!selectedType && <Text type="secondary">{t("approval.flow.chooseType")}</Text>}
											{selectedType && !fields.length && <Text type="secondary">{t("approval.form.noFields")}</Text>}
											{fields.length > 0 && (
												<div className={`${PAYLOAD_GRID_CLASS}`}>
													<PayloadFormItems fields={displayFields} />
												</div>
											)}
										</NumberedCard>

										{fileConfig.documents.enabled && <FileBlock index={3} name="documents" requestId={requestFileId} config={fileConfig.documents} disabled={!editable} uploadRef={documentsRef} />}
										{fileConfig.documents.enabled && editable && signingSteps.length > 0 && (
											<section style={card} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
												<div className="flex min-w-0 flex-1 flex-col gap-0.5">
													<h2 className="m-0 text-base font-semibold">{t("approval.signSlots.title")}</h2>
													<Text type="secondary" className="text-[13px]">
														{!existing
															? t("approval.signSlots.needSave")
															: signableDocuments.length
																? t("approval.signSlots.summary", { placed: placedSlots, total: signingSteps.length * signableDocuments.length })
																: t("approval.signSlots.noPdf")}
													</Text>
												</div>
												<Button disabled={!existing || !signableDocuments.length} onClick={() => setSignSlotsOpen(true)}>
													{t("approval.signSlots.open")}
												</Button>
											</section>
										)}
										{fileConfig.attachments.enabled && (
											<FileBlock
												index={fileConfig.documents.enabled ? 4 : 3}
												name="attachments"
												requestId={requestFileId}
												config={fileConfig.attachments}
												disabled={!editable}
												uploadRef={attachmentsRef}
											/>
										)}
									</div>

									{/* Cột phải: xem trước luồng + tóm tắt */}
									<aside className="flex min-w-0 flex-col gap-5" style={{ flex: "1 1 320px", maxWidth: 380 }}>
										<section style={card}>
											<div className="px-5 py-4" style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
												<h2 className="m-0 text-base font-semibold">{t("approval.flow.title")}</h2>
											</div>
											<div className="p-5">
												<FlowPreview
													preview={preview}
													loading={previewLoading}
													empty={!selectedType}
													edits={flowEdits}
													onEditFlow={existing && editable ? () => setActiveTab("progress") : undefined}
													saveFirst={!existing}
												/>
											</div>
										</section>

										<section style={card} className="px-5 py-4">
											<h2 className="m-0 mb-3 text-base font-semibold">{t("approval.form.summary")}</h2>
											<Descriptions
												size="small"
												column={1}
												colon={false}
												labelStyle={{ color: token.colorTextSecondary }}
												contentStyle={{ justifyContent: "flex-end", textAlign: "right" }}
												items={[
													{ key: "c", label: t("approval.form.category"), children: (existing ? existing.category : types.find(item => item.id === requestTypeId)?.category)?.name ?? "—" },
													{ key: "t", label: t("approval.fields.requestType"), children: selectedType?.name ?? "—" },
													{
														key: "p",
														label: t("approval.form.priority"),
														children: priority !== undefined
															? <span style={{ color: PRIORITY_META[priority as ApprovalPriority].dot, fontWeight: 600 }}>{t(`approval.priority.${priority}`)}</span>
															: "—",
													},
													{ key: "u", label: t("approval.form.submitUnit"), children: unitName ?? "—" },
													...(fileConfig.documents.enabled ? [{ key: "d", label: t("approval.files.documents"), children: t("approval.files.count", { count: documents.length }) }] : []),
													...(fileConfig.attachments.enabled ? [{ key: "a", label: t("approval.files.attachments"), children: t("approval.files.count", { count: attachments.length }) }] : []),
												]}
											/>
										</section>
									</aside>
								</div>
							),
						},
						// Sơ đồ luồng sẽ chạy — sửa luồng ngay trên sơ đồ (quy trình cho phép); chỉ dựng khi mở tab để sơ đồ tự căn khung
						...(existing && selectedType?.hasWorkflow
							? [{
								key: "progress",
								label: tabLabel(<NodeIndexOutlined />, t("approval.detail.progress")),
								destroyOnHidden: true,
								children: (
									<div className="pt-1">
										<NumberedCard title={t("approval.detail.progress")}>
											<FlowEditor
												preview={preview}
												loading={previewLoading}
												fields={displayFields}
												edit={editable ? { value: flowEdits, onChange: setFlowEdits } : undefined}
											/>
										</NumberedCard>
									</div>
								),
							}]
							: []),
						...(existing
							? [{
								key: "history",
								label: tabLabel(<HistoryOutlined />, t("approval.detail.timeline"), existing.histories.length),
								children: (
									<div className="pt-1">
										<NumberedCard title={t("approval.detail.timeline")}>
											<HistoryTimeline
												histories={existing.histories}
												formSchema={existing.requestType.formSchema}
												userNames={{ ...collectUserNames(existing), [existing.requester.id]: existing.requester.fullName }}
											/>
										</NumberedCard>
									</div>
								),
							}]
							: []),
					]}
				/>
			</Form>
			{existing && (
				<SignSlotsModal
					open={signSlotsOpen}
					documents={signableDocuments.map(file => ({ id: file.id, filename: file.filename }))}
					steps={signingSteps}
					value={existing.signSlots ?? []}
					saving={savingSlots}
					onCancel={() => setSignSlotsOpen(false)}
					onSave={saveSignSlots}
				/>
			)}
		</BasicContent>
	);
}
