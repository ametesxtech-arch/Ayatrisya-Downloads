import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';

const dir = await fs.mkdtemp('C:\\Users\\nigam\\AppData\\Local\\Temp\\ayatrisya-mem-');
const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

console.log('Starting Edge browser in headless mode with remote debugging...');
const browserProcess = spawn(edgePath, [
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu',
  '--remote-debugging-port=9222',
  `--user-data-dir=${dir}`,
  'about:blank',
], { stdio: 'ignore' });

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let socket;
try {
  let port = 9222;
  await delay(1500);

  const targetsRes = await fetch(`http://127.0.0.1:${port}/json`);
  const targets = await targetsRes.json();
  const pageTarget = targets.find((t) => t.type === 'page');
  assert(pageTarget, 'No page target found');

  socket = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  let seq = 0;
  const pending = new Map();
  socket.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) entry?.reject(new Error(JSON.stringify(msg.error)));
      else entry?.resolve(msg.result);
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });

  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');

  console.log('Navigating to http://localhost:5173/workspace/chat ...');
  await send('Page.navigate', { url: 'http://localhost:5173/workspace/chat' });
  await delay(3000);

  // 1. Verify IndexedDB is initialized
  console.log('Stage 1: Verifying IndexedDB initialization in real browser...');
  const dbInfo = await evaluate(`
    (async () => {
      const { repository } = await import('/src/storage/repository.ts');
      const db = await repository.db();
      const stores = Array.from(db.objectStoreNames);
      return { success: true, stores };
    })()
  `);
  console.log('IndexedDB stores confirmed:', dbInfo.stores);
  assert(dbInfo.stores.includes('aiMemories'), 'aiMemories store missing');
  assert(dbInfo.stores.includes('aiMemorySummaries'), 'aiMemorySummaries store missing');

  // 2. Chat A: Establish Project Orion & PostgreSQL
  console.log('Stage 2: Executing Chat A - "My project is called Project Orion. Its primary database is PostgreSQL."');
  const chatAResult = await evaluate(`
    (async () => {
      const { repository } = await import('/src/storage/repository.ts');
      const { IntelligentMemoryContextManager } = await import('/src/storage/intelligent-memory-context-manager.ts');
      
      const manager = new IntelligentMemoryContextManager(repository);
      const userMessage = "My project is called Project Orion. Its primary database is PostgreSQL.";
      const assistantReply = "Understood. I will remember that Project Orion uses PostgreSQL as its primary database.";
      
      const extraction = await manager.processTurnAndExtractMemories(userMessage, assistantReply, {
        conversationId: "conv-browser-a"
      });

      // Query IndexedDB directly to verify persistent storage
      const memories = await repository.all('aiMemories');
      const summaries = await repository.all('aiMemorySummaries');

      return {
        extractionAdded: extraction.added.map(m => ({ id: m.id, content: m.content, category: m.category })),
        totalStoredMemories: memories.length,
        memories: memories.map(m => m.content),
        summaryOverview: summaries[0]?.overview || '',
        activeProjects: summaries[0]?.sections?.activeProjects || [],
        technicalEnvironment: summaries[0]?.sections?.technicalEnvironment || []
      };
    })()
  `);

  console.log('Chat A Extraction Result:', JSON.stringify(chatAResult, null, 2));
  assert(chatAResult.totalStoredMemories > 0, 'No memories stored in IndexedDB');
  assert(
    chatAResult.memories.some(c => c.includes('Project Orion') && c.includes('PostgreSQL')),
    'Project Orion & PostgreSQL memory not found in IndexedDB'
  );

  // 3. Chat B: New conversation - Querying "What database does Project Orion use?"
  console.log('Stage 3: Executing Chat B (New Conversation) - "What database does Project Orion use?"');
  const chatBResult = await evaluate(`
    (async () => {
      const { repository } = await import('/src/storage/repository.ts');
      const { IntelligentMemoryContextManager } = await import('/src/storage/intelligent-memory-context-manager.ts');
      const { applyPersonalization } = await import('/src/ai/personalization.ts');
      
      const manager = new IntelligentMemoryContextManager(repository);
      const query = "What database does Project Orion use?";
      
      const contextPkg = await manager.buildContextPackage(query, {
        currentConversationId: "conv-browser-b"
      });

      const prefs = await repository.getPreferences();
      const testHistory = [{ role: "user", content: query }];
      const modelMessages = applyPersonalization(testHistory, prefs.personalization, {
        memories: contextPkg.rankedMemories,
        memorySummary: contextPkg.summaryContext,
        knowledgePassages: contextPkg.knowledgePassages,
        pastConversationExcerpts: contextPkg.pastConversationExcerpts,
        projectContext: contextPkg.projectContext,
      });

      return {
        rankedMemoriesCount: contextPkg.rankedMemories.length,
        topRankedMemory: contextPkg.rankedMemories[0],
        totalEstimatedTokens: contextPkg.totalEstimatedTokens,
        modelPromptPayload: modelMessages[0].content
      };
    })()
  `);

  console.log('Chat B Retrieval & Context Assembly Result:');
  console.log('  Ranked memories count:', chatBResult.rankedMemoriesCount);
  console.log('  Top ranked memory:', chatBResult.topRankedMemory?.content, '(score:', chatBResult.topRankedMemory?.score, ')');
  console.log('  Estimated tokens:', chatBResult.totalEstimatedTokens);
  assert(chatBResult.rankedMemoriesCount > 0, 'No memories retrieved for Chat B');
  assert(
    chatBResult.topRankedMemory?.content.includes('PostgreSQL'),
    'Top ranked memory does not contain PostgreSQL'
  );
  assert(
    chatBResult.modelPromptPayload.includes('PostgreSQL'),
    'Model prompt does not contain PostgreSQL'
  );

  // 4. Chat C: User correction - Switch from PostgreSQL to SQLite
  console.log('Stage 4: Executing Chat C (Correction) - "Actually, Project Orion switched from PostgreSQL to SQLite."');
  const chatCResult = await evaluate(`
    (async () => {
      const { repository } = await import('/src/storage/repository.ts');
      const { IntelligentMemoryContextManager } = await import('/src/storage/intelligent-memory-context-manager.ts');
      
      const manager = new IntelligentMemoryContextManager(repository);
      const correction = "Actually, Project Orion switched from PostgreSQL to SQLite.";
      const assistantReply = "Understood. Project Orion database updated to SQLite.";
      
      const result = await manager.processTurnAndExtractMemories(correction, assistantReply, {
        conversationId: "conv-browser-c"
      });

      const currentMemories = await repository.all('aiMemories');
      return {
        contradictionsDetected: result.contradictionsDetected,
        supersededCount: result.superseded.length,
        currentMemories: currentMemories.map(m => m.content)
      };
    })()
  `);

  console.log('Chat C Correction Result:', JSON.stringify(chatCResult, null, 2));
  assert(chatCResult.contradictionsDetected >= 1, 'Contradiction was not detected');
  assert(
    chatCResult.currentMemories.some(c => c.includes('SQLite')),
    'Updated SQLite memory not in IndexedDB'
  );
  assert(
    !chatCResult.currentMemories.some(c => c.includes('PostgreSQL')),
    'Old PostgreSQL memory was not removed from IndexedDB'
  );

  // 5. Chat D: Querying in new conversation after correction
  console.log('Stage 5: Executing Chat D - Querying updated database in a new conversation');
  const chatDResult = await evaluate(`
    (async () => {
      const { repository } = await import('/src/storage/repository.ts');
      const { IntelligentMemoryContextManager } = await import('/src/storage/intelligent-memory-context-manager.ts');
      
      const manager = new IntelligentMemoryContextManager(repository);
      const query = "What database does Project Orion use?";
      
      const contextPkg = await manager.buildContextPackage(query, {
        currentConversationId: "conv-browser-d"
      });

      return {
        rankedMemories: contextPkg.rankedMemories.map(m => m.content)
      };
    })()
  `);

  console.log('Chat D Retrieved Memories:', chatDResult.rankedMemories);
  assert(
    chatDResult.rankedMemories.some(m => m.includes('SQLite')),
    'Updated SQLite fact not retrieved'
  );
  assert(
    !chatDResult.rankedMemories.some(m => m.includes('PostgreSQL')),
    'Old PostgreSQL fact still retrieved after correction'
  );

  // 6. Test Persistence Across Page Reload
  console.log('Stage 6: Testing memory persistence across browser reload (location.reload())...');
  await send('Page.reload');
  await delay(2500);

  const postReloadMemories = await evaluate(`
    (async () => {
      const { repository } = await import('/src/storage/repository.ts');
      const memories = await repository.all('aiMemories');
      const summaries = await repository.all('aiMemorySummaries');
      return {
        count: memories.length,
        memories: memories.map(m => m.content),
        summaryExists: summaries.length > 0
      };
    })()
  `);

  console.log('Post-Reload Memories in IndexedDB:', postReloadMemories);
  assert(postReloadMemories.count > 0, 'Memories lost after page reload');
  assert(postReloadMemories.memories.some(m => m.includes('SQLite')), 'SQLite memory lost after reload');
  assert(postReloadMemories.summaryExists, 'Summary lost after reload');

  console.log('\n======================================================');
  console.log('ALL REAL BROWSER ACCEPTANCE TESTS PASSED SUCCESSFULLY!');
  console.log('======================================================');
} finally {
  socket?.close();
  browserProcess.kill();
  try {
    await fs.rm(dir, { recursive: true, force: true });
  } catch {}
}
