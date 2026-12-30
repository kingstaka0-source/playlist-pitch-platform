// Fixed, non-sensitive checkpoints for a single approved publication intent.
// Never persist raw request/response data, error messages, captions, signed URLs or tokens.
export const phases = [
    "VERIFY_TARGET", "CHECK_APPROVAL", "CREATE_CONTAINER", "UPLOAD_MEDIA", "PROCESS_MEDIA",
    "PUBLISH_MEDIA", "VERIFY_RECEIPT", "RECEIPT_VERIFIED"
] as const;
export type MetaPhase = typeof phases[number];
const safeCodes = [
    "META_REQUEST_FAILED", "META_INVALID_PAYLOAD", "META_INVALID_ID", "META_INVALID_POST_ID",
    "META_INVALID_RECEIPT", "META_DESTINATION_MISMATCH", "META_APPROVAL_REQUIRED",
    "META_MEDIA_URL_INVALID", "META_IMAGE_INVALID", "META_IMAGE_CONVERSION_FAILED",
    "META_UPLOAD_FAILED", "META_PUBLISH_FAILED", "META_CONFIRMATION_TIMEOUT",
    "META_CONTAINER_UNAVAILABLE", "META_UNVERIFIED_PUBLICATION", "META_UNEXPECTED_ERROR"
] as const;
type SafeCode = typeof safeCodes[number];
export type MetaDiagnostic = {
    phase: MetaPhase;
    uploadId?: string;
    mediaId?: string;
    failure?: SafeCode;
    httpStatus?: number;
    metaCode?: number;
    metaSubcode?: number;
    containerStatus?: "IN_PROGRESS" | "FINISHED" | "ERROR" | "EXPIRED" | "PUBLISHED";
};
export const numericId = (value:unknown): value is string => typeof value === "string" && /^\d{1,40}$/.test(value);
const mediaId = (value:unknown): value is string => typeof value === "string" && /^\d{1,40}(?:_\d{1,40})?$/.test(value);
const safeNumber=(value:unknown):value is number=>typeof value==="number"&&Number.isSafeInteger(value)&&value>=0&&value<=2147483647;
export function readMetaDiagnostic(raw:unknown):MetaDiagnostic|undefined {
    if(!raw||typeof raw!=="object"||Array.isArray(raw))return;
    const d=raw as Record<string,unknown>;
    if(!phases.includes(d.phase as MetaPhase))return;
    const out:MetaDiagnostic={phase:d.phase as MetaPhase};
    if(numericId(d.uploadId))out.uploadId=d.uploadId;
    if(mediaId(d.mediaId))out.mediaId=d.mediaId;
    if(safeCodes.includes(d.failure as SafeCode))out.failure=d.failure as SafeCode;
    if(safeNumber(d.httpStatus)&&d.httpStatus>=100&&d.httpStatus<=599)out.httpStatus=d.httpStatus;
    if(safeNumber(d.metaCode))out.metaCode=d.metaCode;
    if(safeNumber(d.metaSubcode))out.metaSubcode=d.metaSubcode;
    if(typeof d.containerStatus==="string"&&["IN_PROGRESS","FINISHED","ERROR","EXPIRED","PUBLISHED"].includes(d.containerStatus))out.containerStatus=d.containerStatus as MetaDiagnostic["containerStatus"];
    return out;
}
export class MetaRequestError extends Error {
    readonly detail: Pick<MetaDiagnostic,"httpStatus"|"metaCode"|"metaSubcode">;
    constructor(status?:unknown,code?:unknown,subcode?:unknown) {
        super("META_REQUEST_FAILED");
        this.detail={};
        if(safeNumber(status)&&status>=100&&status<=599)this.detail.httpStatus=status;
        if(safeNumber(code))this.detail.metaCode=code;
        if(safeNumber(subcode))this.detail.metaSubcode=subcode;
    }
}
export function diagnosticFailure(error:unknown):Pick<MetaDiagnostic,"failure"|"httpStatus"|"metaCode"|"metaSubcode"> {
    const message=error instanceof Error?error.message:"";
    return {failure:safeCodes.includes(message as SafeCode)?message as SafeCode:"META_UNEXPECTED_ERROR",
        ...(error instanceof MetaRequestError?error.detail:{})};
}
