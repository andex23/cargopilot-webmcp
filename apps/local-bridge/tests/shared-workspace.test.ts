import {mkdtemp} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {BridgeService} from '../src/server/bridge-service';
import {AuditLog} from '../src/server/audit-log';
import {ConfirmationStore} from '../src/server/confirmation-store';
import {MutationQueue} from '../src/server/mutation-queue';
import {CheckpointStore, TaskStore} from '../src/server/collaboration-store';
import {FakeCargoAdapter} from './helpers/fake-adapter';

afterEach(() => vi.restoreAllMocks());

async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cargo-shared-workspace-'));
  const adapter = new FakeCargoAdapter();
  const service = new BridgeService(adapter, new ConfirmationStore(), new MutationQueue(), new AuditLog(path.join(directory, 'audit.jsonl')), new TaskStore(path.join(directory, 'tasks.json'),100), new CheckpointStore(path.join(directory,'checkpoints.json'),30));
  const request = await service.requestActiveTab('human');
  await service.attachActiveTab({requestId:request.data!.request.id,sourceUrl:'https://example.cargo.site/edit/page-1',title:'Selected Work',screenKind:'editor',visibleText:'Portfolio introduction',headings:['Selected Work'],actions:[],links:[],screenshotDataUrl:'data:image/png;base64,AA==',capturedAt:new Date().toISOString(),viewport:{width:1200,height:800},siteName:'Portfolio',pageTitle:'Selected Work'});
  return {service,adapter};
}

describe('shared-tab workspace is the source of truth', () => {
  it('returns the attached screen through workspace without consulting another browser', async () => {
    const {service,adapter} = await fixture();
    adapter.getWorkspace = async () => { throw new Error('Legacy browser must not be consulted'); };
    const workspace = await service.getWorkspace();
    expect(workspace.ok).toBe(true);
    expect(workspace.data).toMatchObject({connected:true,readOnly:true,connectionMode:'active_tab',draftState:'unknown',sharedContext:{screenKind:'editor',visibleText:'Portfolio introduction',freshness:{status:'fresh'}}});
    expect(workspace.data?.selectedSite?.name).toBe('Portfolio');
    expect(workspace.data?.pages.map(page=>page.title)).toEqual(['Selected Work']);
  });

  it('marks expired workspace context stale instead of reviving a different browser', async () => {
    const {service,adapter} = await fixture();
    adapter.getWorkspace = async () => { throw new Error('Legacy browser must not be consulted'); };
    const now = Date.now();
    vi.spyOn(Date,'now').mockReturnValue(now+16000);
    const workspace = await service.getWorkspace(true);
    expect(workspace.data).toMatchObject({connected:false,readOnly:true,sharedContext:{freshness:{status:'stale'}}});
    expect(workspace.recovery).toMatch(/share|refresh/i);
  });

  it('does not let read-only attachment edit another browser through legacy tools', async () => {
    const {service,adapter} = await fixture();
    await expect(service.applyPage({operation:'update',pageId:'page-1',content:{text:'Unauthorized replacement'}})).rejects.toMatchObject({code:'CONFIRMATION_REQUIRED'});
    expect(adapter.pageText).toBe('Hello');
    expect(adapter.publishCalls).toBe(0);
  });
});
