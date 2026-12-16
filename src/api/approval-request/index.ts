import type { PresignedUpload } from "#src/api/attachment";
import type { PdfSignatureInfo } from "#src/api/signing-certificate/types";
import type {
	ApprovalComment,
	ApprovalCommentPayload,
	ApprovalCommentSearchParams,
	ApprovalRequestDetail,
	ApprovalRequestListItem,
	ApprovalRequestPayload,
	ApprovalRequestSearchParams,
	ApprovalSharePayload,
	CreatableRequestType,
	FlowEdits,
	PreviewFlowResult,
	RequestArchiveKind,
	RequestFileCategory,
	SubmitUnit,
} from "./types";
import { ApiService, CrudServiceBase } from "../service-base";

export * from "./types";

export class ApprovalRequestService extends CrudServiceBase<ApprovalRequestListItem> {
	constructor() {
		super({ endpoint: "approval-request", service: ApiService.App });
	}

	fetchRequestTypes() {
		return this.get<CreatableRequestType[]>("request-types", { ignoreLoading: true });
	}

	fetchSubmitUnits() {
		return this.get<SubmitUnit[]>("submit-units", { ignoreLoading: true });
	}

	/** `request`: phiếu đang sửa (bị trả lại thì xem theo phiên bản quy trình đã gắn); `flowEdits`: phần sửa luồng đang soạn */
	fetchPreview(data: { requestType: string, department?: string, payload: Record<string, unknown>, request?: string, flowEdits?: FlowEdits | null }) {
		return this.post<PreviewFlowResult>("preview", { json: data as never, ignoreLoading: true });
	}

	fetchMine(params?: ApprovalRequestSearchParams) {
		return this.get<{ data: ApprovalRequestListItem[], total: number }>("mine", { searchParams: params, ignoreLoading: true });
	}

	fetchAll(params?: ApprovalRequestSearchParams) {
		return this.get<{ data: ApprovalRequestListItem[], total: number }>("", { searchParams: params, ignoreLoading: true });
	}

	fetchDetail(id: string) {
		return this.get<ApprovalRequestDetail>(id, { ignoreLoading: true });
	}

	/** Chữ ký số trên một văn bản PDF của tờ trình */
	fetchSignatures(id: string, fileId: string) {
		return this.get<PdfSignatureInfo[]>(`${id}/files/${fileId}/signatures`, { ignoreLoading: true, timeout: 60_000 });
	}

	fetchCreate(data: ApprovalRequestPayload) {
		return this.post<{ id: string }>("", { json: data as never, ignoreLoading: true });
	}

	fetchUpdate(id: string, data: Partial<Omit<ApprovalRequestPayload, "requestType" | "submit">>) {
		return this.patch<{ id: string }>(id, { json: data as never, ignoreLoading: true });
	}

	fetchDelete(id: string) {
		return this.delete<void>(id, { ignoreLoading: true });
	}

	fetchSubmit(id: string) {
		return this.post<{ id: string }>(`${id}/submit`, { ignoreLoading: true });
	}

	/**
	 * Nhân bản thành bản nháp mới; files: sao chép cả tài liệu và vị trí ký.
	 * formChanged: biểu mẫu đã đổi so với phiếu gốc (nhắc kiểm tra lại các trường)
	 */
	fetchClone(id: string, files: boolean) {
		return this.post<{ id: string, formChanged: boolean }>(`${id}/clone`, { json: { files }, ignoreLoading: true });
	}

	/**
	 * "Tải về toàn bộ": backend kiểm quyền và chốt danh sách tệp, trả link zip dùng một lần;
	 * mở link là trình duyệt tải như một tệp thường (có tiến trình, không giữ cả zip trong bộ nhớ).
	 */
	async downloadArchive(id: string, kind: RequestArchiveKind) {
		const { downloadPath } = await this.post<{ downloadPath: string }>(`${id}/files/archive`, { json: { kind } as never, ignoreLoading: true });
		window.location.assign(`${import.meta.env.VITE_API_APP_BASE_URL.replace(/\/+$/, "")}${downloadPath}`);
	}

	/** Xin link upload thẳng lên R2 cho tệp của tờ trình (id có thể chưa tồn tại — phiếu đang soạn ở client) */
	fetchPresignFileUpload(id: string, category: RequestFileCategory, file: File) {
		return this.post<PresignedUpload>(`${id}/files/presign-upload`, {
			json: { category, filename: file.name, mimetype: file.type, size: file.size } as never,
			ignoreLoading: true,
		});
	}

	fetchCancel(id: string, comment?: string) {
		return this.post<{ id: string }>(`${id}/cancel`, { json: { comment } as never, ignoreLoading: true });
	}

	fetchShare(id: string, data: ApprovalSharePayload) {
		return this.post<{ id: string }>(`${id}/shares`, { json: data as never, ignoreLoading: true });
	}

	fetchRemoveShare(id: string, shareId: string) {
		return this.delete<void>(`${id}/shares/${shareId}`, { ignoreLoading: true });
	}

	/** Bình luận: phân trang theo bình luận gốc, kèm toàn bộ phản hồi */
	fetchComments(id: string, params?: ApprovalCommentSearchParams) {
		return this.get<{ data: ApprovalComment[], total: number, page: number, limit: number }>(`${id}/comments`, { searchParams: params as never, ignoreLoading: true });
	}

	fetchAddComment(id: string, data: ApprovalCommentPayload) {
		return this.post<{ id: string }>(`${id}/comments`, { json: data as never, ignoreLoading: true });
	}

	/** Sửa chỉ đổi nội dung; người được nhắc giữ như lúc viết */
	fetchUpdateComment(id: string, commentId: string, content: string) {
		return this.patch<{ id: string }>(`${id}/comments/${commentId}`, { json: { content } as never, ignoreLoading: true });
	}

	fetchRemoveComment(id: string, commentId: string) {
		return this.delete<void>(`${id}/comments/${commentId}`, { ignoreLoading: true });
	}
}

export const approvalRequestService = new ApprovalRequestService();
