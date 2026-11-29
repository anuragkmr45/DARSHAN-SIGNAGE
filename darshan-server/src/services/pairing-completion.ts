import { assertCertificateTimeCertain } from '@/services/site-time-health';
import { createHash,timingSafeEqual } from 'node:crypto';
import { and,eq } from 'drizzle-orm';
import { schema,type DbExecutor } from '@/db';
import { extractDeviceAuthPublicKeyFromCsr } from '@/utils/device-request-auth';
import { AppError } from '@/utils/app-error';
export type PairingCompletionInput={deviceId:string;requestId:string;credential:string;csr:string};
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
function bindings(input:PairingCompletionInput){const csr=extractDeviceAuthPublicKeyFromCsr(input.csr.trim());if(csr.subjectCommonName.toLowerCase()!==input.deviceId.toLowerCase())throw AppError.conflict('Completion CSR device identity mismatch',{reason:'PAIRING_COMPLETION_CONFLICT'});return{csr_public_key_sha256:sha(csr.publicKeyPem),credential_sha256:sha(input.credential)};}
const matches=(a:string,b:string)=>a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
/** Caller holds the canonical per-device pairing lock, including on replay. */
export async function findPairingCompletion(tx:DbExecutor,input:PairingCompletionInput){
 const [receipt]=await tx.select().from(schema.devicePairingCompletions).where(and(eq(schema.devicePairingCompletions.device_id,input.deviceId),eq(schema.devicePairingCompletions.completion_request_id,input.requestId)));
 if(!receipt)return null;
 const key=bindings(input);if(!matches(receipt.csr_public_key_sha256,key.csr_public_key_sha256)||!matches(receipt.credential_sha256,key.credential_sha256))throw AppError.conflict('Completion request already belongs to different credentials',{reason:'PAIRING_COMPLETION_CONFLICT'});
 const [screen]=await tx.select({id:schema.screens.id}).from(schema.screens).where(eq(schema.screens.id,input.deviceId));
 const [approval]=await tx.select({used:schema.devicePairings.used,retired_reason:schema.devicePairings.retired_reason,device_id:schema.devicePairings.device_id}).from(schema.devicePairings).where(eq(schema.devicePairings.id,receipt.pairing_id));
 if(!screen||!approval?.used||approval.retired_reason!=='CONSUMED'||approval.device_id!==input.deviceId)throw AppError.forbidden('Completed pairing is no longer valid',{reason:'PAIRING_COMPLETION_REVOKED'});
 const [certificate]=await tx.select().from(schema.deviceCertificates).where(and(eq(schema.deviceCertificates.screen_id,input.deviceId),eq(schema.deviceCertificates.serial,receipt.certificate_serial)));
 if(!certificate||!certificate.public_key_pem||!matches(sha(certificate.public_key_pem),receipt.csr_public_key_sha256)||certificate.is_revoked||certificate.revoked_at||!certificate.expires_at)throw AppError.forbidden('Completed pairing credentials are no longer valid',{reason:'PAIRING_COMPLETION_REVOKED'});
 if(certificate.expires_at.getTime()<=Date.now()){assertCertificateTimeCertain('completion_certificate_expired');throw AppError.forbidden('Completed pairing credentials are no longer valid',{reason:'PAIRING_COMPLETION_REVOKED'});}
 return{success:true,message:'Device pairing completed. Certificate issued.',device_id:input.deviceId,completion_request_id:input.requestId,certificate:certificate.certificate_pem,ca_certificate:receipt.ca_certificate,fingerprint:certificate.serial,expires_at:certificate.expires_at.toISOString()};
}
export async function savePairingCompletion(tx:DbExecutor,input:PairingCompletionInput,issued:{pairingId:string;serial:string;caCertificate:string}){await tx.insert(schema.devicePairingCompletions).values({device_id:input.deviceId,completion_request_id:input.requestId,pairing_id:issued.pairingId,...bindings(input),certificate_serial:issued.serial,ca_certificate:issued.caCertificate});}
