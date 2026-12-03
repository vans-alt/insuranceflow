'use strict';
/**
 * Azure Blob Storage adapter — the document-service's file store (no other service touches it).
 *   Local:  Azurite emulator via AZURE_STORAGE_CONNECTION_STRING
 *   Azure:  AZURE_STORAGE_CONNECTION_STRING, or AZURE_STORAGE_ACCOUNT_URL + managed identity
 *           (DefaultAzureCredential; grant the identity "Storage Blob Data Contributor").
 */
const { BlobServiceClient } = require('@azure/storage-blob');

class BlobStore {
  constructor({ connectionString, accountUrl, container }) {
    if (connectionString) {
      this.service = BlobServiceClient.fromConnectionString(connectionString);
    } else if (accountUrl) {
      const { DefaultAzureCredential } = require('@azure/identity');
      this.service = new BlobServiceClient(accountUrl, new DefaultAzureCredential());
    } else {
      throw new Error('Set AZURE_STORAGE_CONNECTION_STRING or AZURE_STORAGE_ACCOUNT_URL');
    }
    this.container = this.service.getContainerClient(container);
  }

  async ensureContainer() {
    await this.container.createIfNotExists(); // private by default: no public access
  }

  async upload(name, buffer, metadata = {}, contentType = 'application/pdf') {
    const blob = this.container.getBlockBlobClient(name);
    // metadata keys must be valid C# identifiers → lowercase alphanumerics only
    const meta = Object.fromEntries(Object.entries(metadata)
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([k, v]) => [k.toLowerCase().replace(/[^a-z0-9]/g, ''), String(v)]));
    await blob.uploadData(buffer, {
      blobHTTPHeaders: { blobContentType: contentType, blobCacheControl: 'private, max-age=0' },
      metadata: meta,
    });
    return name;
  }

  /** All blobs under a prefix, with etag + metadata (used to import PDFs you uploaded yourself). */
  async list(prefix = '') {
    const out = [];
    for await (const b of this.container.listBlobsFlat({ prefix: prefix || undefined, includeMetadata: true })) {
      out.push({ name: b.name, etag: b.properties.etag, size: b.properties.contentLength, metadata: b.metadata || {} });
    }
    return out;
  }

  /** Returns a Node readable stream + length for piping to the HTTP response. */
  async download(name) {
    const res = await this.container.getBlobClient(name).download();
    return { stream: res.readableStreamBody, contentLength: res.contentLength };
  }
}

module.exports = { BlobStore };
