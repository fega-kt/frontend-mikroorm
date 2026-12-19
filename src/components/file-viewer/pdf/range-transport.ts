import { PDFDataRangeTransport } from "pdfjs-dist";

/** Kích thước một đoạn: khớp rangeChunkSize của pdf.js (pdf-view) nên các request luôn bắt đầu ở bội số của nó */
export const RANGE_CHUNK_BYTES = 256 * 1024;

/** Trần bộ nhớ cho các đoạn đã tải trong phiên (mở lại tệp vừa xem không phải tải lại) */
const CACHE_MAX_BYTES = 64 * 1024 * 1024;

export interface RangeSource {
	/** URL stream hiện tại (token ngắn hạn) */
	getUrl: () => string
	/** Token hết hạn (401): xin URL mới rồi tải lại đoạn đó */
	refreshUrl: () => Promise<string>
	/** Số byte đã tải về (để hiện tiến độ) */
	onProgress: (loaded: number, total: number) => void
	/** Tải một đoạn thất bại hẳn: pdf.js không tự báo lỗi nên phải đánh dấu ở ngoài */
	onError: (error: unknown) => void
	/**
	 * Khóa cache của nội dung được stream (vd `${fileId}:view`, `${fileId}:pdf`): tệp bất biến nên cùng khóa + cùng dung lượng
	 * là cùng byte. Chỉ cache khi backend báo đúng dung lượng object (exactSize) — không thì bản gốc / bản xem có thể lẫn nhau.
	 */
	cacheKey?: string
}

/** Các đoạn đã tải, khóa `${cacheKey}|${total}|${chỉ số đoạn}`; Map giữ thứ tự dùng gần nhất — đầy thì bỏ đoạn cũ nhất */
const chunkCache = new Map<string, Uint8Array>();
let cachedBytes = 0;

function cacheGet(key: string) {
	const value = chunkCache.get(key);
	if (value) {
		chunkCache.delete(key);
		chunkCache.set(key, value);
	}
	return value;
}

function cachePut(key: string, value: Uint8Array) {
	if (chunkCache.has(key))
		return;
	chunkCache.set(key, value);
	cachedBytes += value.byteLength;
	for (const [oldKey, old] of chunkCache) {
		if (cachedBytes <= CACHE_MAX_BYTES)
			break;
		chunkCache.delete(oldKey);
		cachedBytes -= old.byteLength;
	}
}

/** Độ dài đúng của đoạn thứ `index` trong object `total` byte */
const chunkLength = (index: number, total: number) => Math.min(RANGE_CHUNK_BYTES, total - index * RANGE_CHUNK_BYTES);

/** Ghi các đoạn trọn vẹn của [begin, begin + bytes.length) vào cache (chỉ khi begin thẳng hàng với đoạn) */
function storeChunks(prefix: string, total: number, begin: number, bytes: Uint8Array) {
	if (begin % RANGE_CHUNK_BYTES !== 0)
		return;
	for (let offset = 0; offset < bytes.length; offset += RANGE_CHUNK_BYTES) {
		const index = (begin + offset) / RANGE_CHUNK_BYTES;
		const piece = bytes.slice(offset, offset + RANGE_CHUNK_BYTES);
		if (piece.length === chunkLength(index, total))
			cachePut(`${prefix}|${index}`, piece);
	}
}

/** Ghép [begin, end) từ cache; thiếu đoạn nào thì undefined */
function readChunks(prefix: string, total: number, begin: number, end: number) {
	if (begin % RANGE_CHUNK_BYTES !== 0 || end > total)
		return undefined;
	const pieces: Uint8Array[] = [];
	let length = 0;
	for (let index = begin / RANGE_CHUNK_BYTES; index * RANGE_CHUNK_BYTES < end; index++) {
		const piece = cacheGet(`${prefix}|${index}`);
		if (!piece)
			return undefined;
		pieces.push(piece);
		length += piece.length;
	}
	if (length < end - begin)
		return undefined;
	const result = new Uint8Array(end - begin);
	let offset = 0;
	for (const piece of pieces) {
		const take = Math.min(piece.length, end - begin - offset);
		result.set(piece.subarray(0, take), offset);
		offset += take;
	}
	return result;
}

/** Tổng dung lượng từ header "Content-Range: bytes 0-262143/22070000" */
function totalFromContentRange(header: string | null) {
	const total = Number(header?.split("/")[1]);
	return Number.isFinite(total) && total > 0 ? total : undefined;
}

/**
 * Nguồn dữ liệu cho pdf.js chỉ đi bằng request Range: trình duyệt không bao giờ tải nguyên file,
 * pdf.js xin đoạn nào (trang đang xem, bảng xref…) thì tải đoạn đó.
 * Không dùng `getDocument({ url })` vì cách đó luôn mở một request tải cả file trước rồi mới chuyển sang Range.
 *
 * Tăng tốc lúc mở:
 * - biết chính xác dung lượng (`exactSize`) thì tải đoạn cuối (trailer / xref — pdf.js luôn đọc ngay sau đoạn đầu)
 *   song song với đoạn đầu thay vì chờ nối tiếp;
 * - các đoạn đã tải được giữ trong bộ nhớ theo `cacheKey`: mở lại tệp vừa xem gần như tức thì.
 */
export async function openRangeTransport(source: RangeSource, sizeHint: number, exactSize?: number) {
	let loaded = 0;
	let total = exactSize;
	const prefix = source.cacheKey && exactSize !== undefined ? `${source.cacheKey}|${exactSize}` : undefined;
	const inflight = new Map<string, Promise<Uint8Array>>();

	async function fetchRange(begin: number, end: number, retried = false): Promise<{ chunk: Uint8Array, total?: number }> {
		const response = await fetch(source.getUrl(), { headers: { Range: `bytes=${begin}-${end - 1}` } });
		if (response.status === 401 && !retried) {
			await source.refreshUrl();
			return fetchRange(begin, end, true);
		}
		if (!response.ok)
			throw new Error(`Range request failed: ${response.status}`);
		const chunk = new Uint8Array(await response.arrayBuffer());
		// Server không hỗ trợ Range (200): đã nhận cả file
		const responseTotal = response.status === 206 ? totalFromContentRange(response.headers.get("Content-Range")) : chunk.length;
		return { chunk, total: responseTotal };
	}

	/** Một đoạn [begin, end): lấy từ cache, hoặc chung request đang tải cùng đoạn, hoặc tải mới */
	function load(begin: number, end: number): Promise<Uint8Array> {
		const cached = prefix && exactSize !== undefined ? readChunks(prefix, exactSize, begin, end) : undefined;
		if (cached)
			return Promise.resolve(cached);
		const key = `${begin}-${end}`;
		const pending = inflight.get(key);
		if (pending)
			return pending;
		const promise = fetchRange(begin, end).then(({ chunk, total: responseTotal }) => {
			total ??= responseTotal;
			if (prefix && exactSize !== undefined && responseTotal === exactSize)
				storeChunks(prefix, exactSize, begin, chunk);
			return chunk;
		}).finally(() => inflight.delete(key));
		inflight.set(key, promise);
		return promise;
	}

	const headEnd = Math.min(RANGE_CHUNK_BYTES, total ?? (sizeHint || RANGE_CHUNK_BYTES));
	// Đoạn cuối chứa trailer / xref: pdf.js xin ngay sau đoạn đầu, tải luôn cùng lúc (chỉ khi biết chính xác dung lượng)
	if (exactSize !== undefined && exactSize > RANGE_CHUNK_BYTES * 2) {
		const tailBegin = Math.floor((exactSize - 1) / RANGE_CHUNK_BYTES) * RANGE_CHUNK_BYTES;
		// Lỗi để pdf.js gặp lại khi thật sự xin đoạn này
		load(tailBegin, exactSize).catch(() => undefined);
	}
	const head = await load(0, headEnd);
	total ??= head.length;
	loaded = head.length;
	source.onProgress(loaded, total);
	const length = total;

	class RangeTransport extends PDFDataRangeTransport {
		override requestDataRange(begin: number, end: number) {
			load(begin, end)
				.then((chunk) => {
					loaded = Math.min(length, loaded + chunk.length);
					source.onProgress(loaded, length);
					// Bản sao: pdf.js có thể chuyển (transfer) buffer sang worker, làm hỏng bản đang giữ trong cache
					this.onDataRange(begin, chunk.slice());
				})
				.catch(source.onError);
		}
	}

	return { transport: new RangeTransport(length, head.slice()), total: length };
}
