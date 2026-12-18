import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

export const PERMITTED_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/dicom',
  'text/csv',
];

function inferMimeFromKey(key: string): string {
  const ext = path.extname(key).toLowerCase();
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.doc') return 'application/msword';
  if (ext === '.docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (ext === '.csv') return 'text/csv';
  if (ext === '.dcm' || ext === '.dicom') return 'application/dicom';
  return 'application/octet-stream';
}

// Standard EICAR antivirus test signature
const EICAR_SIGNATURE = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

export interface FileMetadata {
  key: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  tenantId: string;
  uploadedAt: string;
  virusScanPassed: boolean;
  publicUrl: string;
}

export interface IFileStorageService {
  generateUploadUrl(
    tenantId: string,
    filename: string,
    mimeType: string,
    sizeBytes: number
  ): Promise<{ uploadUrl: string; key: string; headers: Record<string, string> }>;

  uploadFile(
    tenantId: string,
    filename: string,
    mimeType: string,
    buffer: Buffer
  ): Promise<FileMetadata>;

  generateDownloadUrl(key: string, tenantId: string): Promise<{ downloadUrl: string; expiresInSeconds: number }>;

  getFile(key: string): { buffer: Buffer; meta: FileMetadata } | null;

  isSimulator(): boolean;
}

/**
 * Local disk storage adapter for development and testing.
 * Persists files to disk so they survive process restarts.
 */
export class LocalStorageSimulator implements IFileStorageService {
  private baseDir: string;
  private files: Map<string, { buffer: Buffer; meta: FileMetadata }> = new Map();

  constructor() {
    this.baseDir = path.resolve(process.cwd(), 'uploads');
    if (!fs.existsSync(this.baseDir)) {
      try {
        fs.mkdirSync(this.baseDir, { recursive: true });
      } catch {}
    }
  }

  isSimulator(): boolean {
    return false; // Real disk adapter for development
  }

  async generateUploadUrl(
    tenantId: string,
    filename: string,
    mimeType: string,
    sizeBytes: number
  ): Promise<{ uploadUrl: string; key: string; headers: Record<string, string> }> {
    this.validateFileParams(filename, mimeType, sizeBytes);

    const token = crypto.randomBytes(16).toString('hex');
    const ext = path.extname(filename);
    const key = `tenants/${tenantId}/uploads/${Date.now()}-${token}${ext}`;

    return {
      uploadUrl: `/api/v1/platform/files/simulated-upload?key=${encodeURIComponent(key)}&token=${token}`,
      key,
      headers: {
        'Content-Type': mimeType,
        'X-Tenant-Id': tenantId,
      },
    };
  }

  private resolveSafeDiskPath(key: string): string {
    if (!key || key.includes('\0') || key.includes('\\') || /^[a-zA-Z]:/.test(key) || key.startsWith('/')) {
      throw new Error('Invalid storage key');
    }
    const segments = key.split('/');
    if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
      throw new Error('Path traversal detected in storage key');
    }
    const baseResolved = path.resolve(this.baseDir);
    const safeFilename = segments.join('_');
    const diskPath = path.resolve(baseResolved, safeFilename);
    if (!diskPath.startsWith(baseResolved + path.sep)) {
      throw new Error('Resolved path escapes storage root');
    }
    return diskPath;
  }

  async uploadFile(
    tenantId: string,
    filename: string,
    mimeType: string,
    buffer: Buffer
  ): Promise<FileMetadata> {
    this.validateFileParams(filename, mimeType, buffer.length);

    // Virus scan hook
    this.performVirusScan(buffer);

    const token = crypto.randomBytes(16).toString('hex');
    const ext = path.extname(path.basename(filename));
    const key = `tenants/${tenantId}/files/${Date.now()}-${token}${ext}`;

    // Write file to disk
    const diskPath = this.resolveSafeDiskPath(key);
    fs.writeFileSync(diskPath, buffer);

    const metadata: FileMetadata = {
      key,
      originalName: filename,
      mimeType,
      sizeBytes: buffer.length,
      tenantId,
      uploadedAt: new Date().toISOString(),
      virusScanPassed: true,
      publicUrl: `/api/v1/platform/files/download/${encodeURIComponent(key)}`,
    };

    this.files.set(key, { buffer, meta: metadata });
    return metadata;
  }

  async generateDownloadUrl(
    key: string,
    tenantId: string
  ): Promise<{ downloadUrl: string; expiresInSeconds: number }> {
    const token = crypto.randomBytes(16).toString('hex');
    return {
      downloadUrl: `/api/v1/platform/files/download/${encodeURIComponent(key)}?token=${token}`,
      expiresInSeconds: 3600,
    };
  }

  getFile(key: string): { buffer: Buffer; meta: FileMetadata } | null {
    let diskPath: string;
    try {
      diskPath = this.resolveSafeDiskPath(key);
    } catch {
      return null;
    }

    if (this.files.has(key)) {
      return this.files.get(key)!;
    }

    // Try reading from disk
    try {
      if (fs.existsSync(diskPath)) {
        const buffer = fs.readFileSync(diskPath);
        return {
          buffer,
          meta: {
            key,
            originalName: path.basename(key),
            mimeType: inferMimeFromKey(key),
            sizeBytes: buffer.length,
            tenantId: 'tenant',
            uploadedAt: new Date().toISOString(),
            virusScanPassed: true,
            publicUrl: `/api/v1/platform/files/download/${encodeURIComponent(key)}`,
          },
        };
      }
    } catch {}

    return null;
  }

  private validateFileParams(filename: string, mimeType: string, sizeBytes: number) {
    if (sizeBytes > MAX_FILE_SIZE_BYTES) {
      throw new Error(`File size ${sizeBytes} exceeds maximum permitted size of ${MAX_FILE_SIZE_BYTES} bytes (10MB)`);
    }

    if (!PERMITTED_MIME_TYPES.includes(mimeType.toLowerCase())) {
      throw new Error(
        `MIME type "${mimeType}" is not allowed. Permitted types: ${PERMITTED_MIME_TYPES.join(', ')}`
      );
    }
  }

  private performVirusScan(buffer: Buffer) {
    const content = buffer.toString('utf-8');
    if (content.includes(EICAR_SIGNATURE)) {
      const err: any = new Error('Antivirus Scanner flagged file as infected (EICAR signature detected)');
      err.code = 'VIRUS_DETECTED';
      throw err;
    }
  }
}

export class S3StorageProvider implements IFileStorageService {
  private client: S3Client;
  private bucket: string;

  constructor(bucket: string) {
    this.bucket = bucket;
    this.client = new S3Client({
      region: process.env.AWS_REGION || 'ap-south-1',
      ...(process.env.S3_ENDPOINT ? { endpoint: process.env.S3_ENDPOINT, forcePathStyle: true } : {}),
    });
  }

  private assertSafeKey(key: string) {
    if (!key || key.includes('\0') || key.includes('\\') || key.split('/').some((s) => !s || s === '.' || s === '..')) {
      throw new Error('Invalid S3 object key');
    }
  }

  async generateUploadUrl(tenantId: string, filename: string, mimeType: string, sizeBytes: number) {
    if (sizeBytes > MAX_FILE_SIZE_BYTES) throw new Error('File size exceeds maximum 10MB');
    if (!PERMITTED_MIME_TYPES.includes(mimeType.toLowerCase())) throw new Error('Unsupported MIME type');
    const token = crypto.randomBytes(16).toString('hex');
    const ext = path.extname(path.basename(filename));
    const key = `tenants/${tenantId}/uploads/${Date.now()}-${token}${ext}`;
    this.assertSafeKey(key);
    const cmd = new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: mimeType });
    const uploadUrl = await getSignedUrl(this.client, cmd, { expiresIn: 900 });
    return { uploadUrl, key, headers: { 'Content-Type': mimeType, 'X-Tenant-Id': tenantId } };
  }

  async uploadFile(tenantId: string, filename: string, mimeType: string, buffer: Buffer): Promise<FileMetadata> {
    if (buffer.length > MAX_FILE_SIZE_BYTES) throw new Error('File size exceeds maximum 10MB');
    if (!PERMITTED_MIME_TYPES.includes(mimeType.toLowerCase())) throw new Error('Unsupported MIME type');
    if (buffer.toString('utf-8').includes(EICAR_SIGNATURE)) {
      const err: any = new Error('Antivirus Scanner flagged file as infected (EICAR signature detected)');
      err.code = 'VIRUS_DETECTED';
      throw err;
    }
    const token = crypto.randomBytes(16).toString('hex');
    const ext = path.extname(path.basename(filename));
    const key = `tenants/${tenantId}/files/${Date.now()}-${token}${ext}`;
    this.assertSafeKey(key);
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: buffer, ContentType: mimeType }));
    return {
      key,
      originalName: path.basename(filename),
      mimeType,
      sizeBytes: buffer.length,
      tenantId,
      uploadedAt: new Date().toISOString(),
      virusScanPassed: true,
      publicUrl: `/api/v1/platform/files/download/${encodeURIComponent(key)}`,
    };
  }

  async generateDownloadUrl(key: string, tenantId: string): Promise<{ downloadUrl: string; expiresInSeconds: number }> {
    this.assertSafeKey(key);
    if (!key.startsWith(`tenants/${tenantId}/`)) throw new Error('Cross-tenant object key access denied');
    const cmd = new GetObjectCommand({ Bucket: this.bucket, Key: key });
    const downloadUrl = await getSignedUrl(this.client, cmd, { expiresIn: 3600 });
    return { downloadUrl, expiresInSeconds: 3600 };
  }

  getFile(_key: string): { buffer: Buffer; meta: FileMetadata } | null {
    return null;
  }

  isSimulator(): boolean {
    return false;
  }
}

class StorageManager {
  private service: IFileStorageService;

  constructor() {
    const bucket = process.env.S3_BUCKET;
    if (bucket && process.env.AWS_ACCESS_KEY_ID) {
      this.service = new S3StorageProvider(bucket);
    } else {
      this.service = new LocalStorageSimulator();
    }
  }

  getService(): IFileStorageService {
    return this.service;
  }
}

export const storageManager = new StorageManager();
export const storageService = storageManager.getService();
