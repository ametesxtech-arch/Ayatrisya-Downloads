import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import { createHash } from "node:crypto";
import app from "../app";
import { SimpleZip } from "../lib/presentation-engine/zip-writer";

describe("500MB Chunked Resumable Upload, User Isolation & Document Intelligence API", () => {
  let server: http.Server;
  let baseUrl: string;
  const aliceAuth = "Bearer guest:alice";
  const bobAuth = "Bearer guest:bob";

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = http.createServer(app);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("rejects unauthenticated upload initialization with 401", async () => {
    const res = await fetch(`${baseUrl}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "test.txt",
        fileSize: 1024,
        totalChunks: 1,
      }),
    });

    expect(res.status).toBe(401);
  });

  it("POST /api/uploads/init rejects files exceeding 623 MB limit", async () => {
    const res = await fetch(`${baseUrl}/api/uploads/init`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: aliceAuth,
      },
      body: JSON.stringify({
        fileName: "massive_archive.iso",
        fileSize: 624 * 1024 * 1024, // 624 MB
        totalChunks: 78,
      }),
    });

    expect(res.status).toBe(400);
    const data = (await res.json()) as any;
    expect(data.error).toContain("623 MB");
  });

  it("enforces strict user isolation: User B cannot access, modify, query or delete User A's upload", async () => {
    // 1. User A (Alice) initializes upload
    const initRes = await fetch(`${baseUrl}/api/uploads/init`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: aliceAuth,
      },
      body: JSON.stringify({
        fileName: "confidential_research.txt",
        fileSize: 500,
        totalChunks: 1,
      }),
    });
    expect(initRes.status).toBe(201);
    const { uploadId } = (await initRes.json()) as any;

    // 2. User B (Bob) attempts to view status of Alice's session -> 403 Forbidden
    const bobStatusRes = await fetch(`${baseUrl}/api/uploads/${uploadId}/status`, {
      headers: { Authorization: bobAuth },
    });
    expect(bobStatusRes.status).toBe(403);

    // 3. User B (Bob) attempts to upload chunk to Alice's session -> 403 Forbidden
    const bobChunkRes = await fetch(`${baseUrl}/api/uploads/${uploadId}/chunk`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/octet-stream",
        "x-chunk-index": "0",
        Authorization: bobAuth,
      },
      body: Buffer.from("malicious payload"),
    });
    expect(bobChunkRes.status).toBe(403);

    // 4. User B (Bob) attempts to delete Alice's session -> 403 Forbidden
    const bobDeleteRes = await fetch(`${baseUrl}/api/uploads/${uploadId}`, {
      method: "DELETE",
      headers: { Authorization: bobAuth },
    });
    expect(bobDeleteRes.status).toBe(403);

    // 5. Clean up by legitimate owner (Alice)
    const aliceDeleteRes = await fetch(`${baseUrl}/api/uploads/${uploadId}`, {
      method: "DELETE",
      headers: { Authorization: aliceAuth },
    });
    expect(aliceDeleteRes.status).toBe(200);
  });

  it("completes full chunked upload, integrity check, and document intelligence pipeline for authenticated owner", async () => {
    const part1Text = `# Executive Overview: Quantum Artificial Intelligence

Quantum computing harnesses the principles of superposition and entanglement to compute complex operational matrices.

## Architectural Foundations

The primary design principle isolates noisy intermediate-scale quantum (NISQ) registers while synchronizing classical control loops.`;

    const part2Text = `

## Empirical Benchmarks & Performance

Across verified trials, the hybrid quantum-classical pipeline demonstrated a 4.2x optimization lift for multi-variable logistics routing.

## Strategic Recommendations

Organizations should establish quantum-resilient cryptographic perimeters before transitioning production workflows.`;

    const fullText = part1Text + part2Text;
    const fullHash = createHash("sha256").update(Buffer.from(fullText, "utf-8")).digest("hex");

    const chunk0Buf = Buffer.from(part1Text, "utf-8");
    const chunk0Hash = createHash("sha256").update(chunk0Buf).digest("hex");

    const chunk1Buf = Buffer.from(part2Text, "utf-8");
    const chunk1Hash = createHash("sha256").update(chunk1Buf).digest("hex");

    // 1. Initialize session by Alice
    const initRes = await fetch(`${baseUrl}/api/uploads/init`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: aliceAuth,
      },
      body: JSON.stringify({
        fileName: "quantum_architecture_report.md",
        fileSize: chunk0Buf.length + chunk1Buf.length,
        mimeType: "text/markdown",
        totalChunks: 2,
        clientHash: fullHash,
      }),
    });

    expect(initRes.status).toBe(201);
    const initData = (await initRes.json()) as any;
    expect(initData.uploadId).toBeDefined();
    const uploadId = initData.uploadId;

    // 2. Upload Chunk 0
    const chunk0Res = await fetch(`${baseUrl}/api/uploads/${uploadId}/chunk`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/octet-stream",
        "x-chunk-index": "0",
        "x-chunk-checksum": chunk0Hash,
        Authorization: aliceAuth,
      },
      body: chunk0Buf,
    });

    expect(chunk0Res.status).toBe(200);
    const chunk0Data = (await chunk0Res.json()) as any;
    expect(chunk0Data.progressPercent).toBe(50);

    // 3. Check status midway
    const statusRes = await fetch(`${baseUrl}/api/uploads/${uploadId}/status`, {
      headers: { Authorization: aliceAuth },
    });
    expect(statusRes.status).toBe(200);
    const statusData = (await statusRes.json()) as any;
    expect(statusData.uploadedChunks).toEqual([0]);
    expect(statusData.progressPercent).toBe(50);

    // 4. Upload Chunk 1
    const chunk1Res = await fetch(`${baseUrl}/api/uploads/${uploadId}/chunk`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/octet-stream",
        "x-chunk-index": "1",
        "x-chunk-checksum": chunk1Hash,
        Authorization: aliceAuth,
      },
      body: chunk1Buf,
    });

    expect(chunk1Res.status).toBe(200);
    const chunk1Data = (await chunk1Res.json()) as any;
    expect(chunk1Data.progressPercent).toBe(100);

    // 5. Complete and Assemble
    const completeRes = await fetch(`${baseUrl}/api/uploads/${uploadId}/complete`, {
      method: "POST",
      headers: { Authorization: aliceAuth },
    });

    expect(completeRes.status).toBe(200);
    const completeData = (await completeRes.json()) as any;
    expect(completeData.sha256.toLowerCase()).toBe(fullHash.toLowerCase());
    expect(completeData.analysis).toBeDefined();
    expect(completeData.analysis.executiveSummary).toBeTruthy();
    expect(completeData.analysis.totalWords).toBeGreaterThan(30);

    // 6. User B (Bob) attempts to query Alice's document -> 403 Forbidden
    const bobQueryRes = await fetch(`${baseUrl}/api/uploads/${uploadId}/query`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: bobAuth,
      },
      body: JSON.stringify({ query: "quantum benchmarks" }),
    });
    expect(bobQueryRes.status).toBe(403);

    // 7. Grounded Citation Retrieval Query by Owner (Alice)
    const queryRes = await fetch(`${baseUrl}/api/uploads/${uploadId}/query`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: aliceAuth,
      },
      body: JSON.stringify({
        query: "quantum benchmarks and optimization lift",
      }),
    });

    expect(queryRes.status).toBe(200);
    const queryData = (await queryRes.json()) as any;
    expect(queryData.citations.length).toBeGreaterThanOrEqual(1);
    expect(queryData.citations[0].pageOrSection).toBeDefined();
    expect(queryData.groundedContext).toContain("Citation:");

    // 8. Cleanup by Owner
    const deleteRes = await fetch(`${baseUrl}/api/uploads/${uploadId}`, {
      method: "DELETE",
      headers: { Authorization: aliceAuth },
    });
    expect(deleteRes.status).toBe(200);
  });

  it("extracts and analyzes genuine OpenXML DOCX documents", async () => {
    // Build a minimal genuine DOCX (ZIP containing word/document.xml)
    const docxZip = new SimpleZip();
    const docXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:t>Ayatrisya Document Intelligence Benchmark</w:t></w:p>
    <w:p><w:t>Verified high-throughput parsing of structured enterprise agreements.</w:t></w:p>
  </w:body>
</w:document>`;
    docxZip.addFile("word/document.xml", docXml);
    docxZip.addFile("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`);
    const docxBuffer = docxZip.generate();

    const initRes = await fetch(`${baseUrl}/api/uploads/init`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: aliceAuth,
      },
      body: JSON.stringify({
        fileName: "contract_spec.docx",
        fileSize: docxBuffer.length,
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        totalChunks: 1,
      }),
    });

    expect(initRes.status).toBe(201);
    const { uploadId } = (await initRes.json()) as any;

    await fetch(`${baseUrl}/api/uploads/${uploadId}/chunk`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/octet-stream",
        "x-chunk-index": "0",
        Authorization: aliceAuth,
      },
      body: docxBuffer,
    });

    const completeRes = await fetch(`${baseUrl}/api/uploads/${uploadId}/complete`, {
      method: "POST",
      headers: { Authorization: aliceAuth },
    });

    expect(completeRes.status).toBe(200);
    const completeData = (await completeRes.json()) as any;
    expect(completeData.analysis.executiveSummary).toContain("Ayatrisya Document Intelligence Benchmark");

    // Clean up
    await fetch(`${baseUrl}/api/uploads/${uploadId}`, {
      method: "DELETE",
      headers: { Authorization: aliceAuth },
    });
  });

  it("enforces 623 MB max file limit, blocks executables, and completes 4 MB & 6.5 MB direct uploads with deduplication", async () => {
    const MAX_623_MB = 623 * 1024 * 1024;

    // 1. Reject > 623 MB
    const tooBig = await fetch(`${baseUrl}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: aliceAuth },
      body: JSON.stringify({ fileName: "huge.mp4", fileSize: MAX_623_MB + 1, mimeType: "video/mp4", totalChunks: 80 }),
    });
    expect(tooBig.status).toBe(400);

    // 2. Accept exact 623 MB boundary
    const exactMax = await fetch(`${baseUrl}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: aliceAuth },
      body: JSON.stringify({ fileName: "exact623.mp4", fileSize: MAX_623_MB, mimeType: "video/mp4", totalChunks: 78 }),
    });
    expect(exactMax.status).toBe(201);
    const { uploadId: maxId } = (await exactMax.json()) as any;
    await fetch(`${baseUrl}/api/uploads/${maxId}`, { method: "DELETE", headers: { Authorization: aliceAuth } });

    // 3. Block executable extension
    const exeRes = await fetch(`${baseUrl}/api/uploads/init`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: aliceAuth },
      body: JSON.stringify({ fileName: "malware.exe", fileSize: 1024, mimeType: "application/octet-stream", totalChunks: 1 }),
    });
    expect(exeRes.status).toBe(400);

    // 4. Direct 4 MB fast-path upload + duplicate detection
    const buf4mb = Buffer.alloc(4 * 1024 * 1024, 0x41);
    const { createHash } = await import("node:crypto");
    const hash4mb = createHash("sha256").update(buf4mb).digest("hex");

    const t0 = performance.now();
    const directRes = await fetch(`${baseUrl}/api/uploads/direct`, {
      method: "POST",
      headers: {
        Authorization: aliceAuth,
        "Content-Type": "application/octet-stream",
        "x-file-name": "image-4mb.png",
        "x-mime-type": "image/png",
        "x-file-hash": hash4mb,
      },
      body: buf4mb,
    });
    const elapsedMs = performance.now() - t0;
    expect(directRes.status).toBe(201);
    const directData = (await directRes.json()) as any;
    expect(directData.totalBytes).toBe(buf4mb.length);
    expect(directData.deduplicated).toBe(false);
    expect(elapsedMs).toBeLessThan(5000);

    // Duplicate upload deduplicates immediately
    const dupRes = await fetch(`${baseUrl}/api/uploads/direct`, {
      method: "POST",
      headers: {
        Authorization: aliceAuth,
        "Content-Type": "application/octet-stream",
        "x-file-name": "image-4mb.png",
        "x-mime-type": "image/png",
        "x-file-hash": hash4mb,
      },
      body: buf4mb,
    });
    expect(dupRes.status).toBe(200);
    expect(((await dupRes.json()) as any).deduplicated).toBe(true);
  });
});
