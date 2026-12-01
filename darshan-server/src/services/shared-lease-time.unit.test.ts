import { beforeEach,describe,expect,it,vi } from 'vitest';
const state=vi.hoisted(()=>({transaction:vi.fn(),execute:vi.fn(),updates:vi.fn()}));
vi.mock('@/db',async()=>({schema:await vi.importActual('@/db/schema'),registerDatabaseShutdownHook:()=>{},getDatabase:()=>({execute:state.execute,transaction:state.transaction,update:state.updates})}));
vi.mock('@/realtime/device-gateway',()=>({sendDeviceNotification:vi.fn()}));
vi.mock('@/services/ordinary-authority-epoch',()=>({ordinaryAuthorityEnabled:()=>true,assertOrdinaryAuthorityReady:vi.fn(async()=>({}))}));
vi.mock('@/services/database-time-health',()=>{throw Error('Removed time prerequisite imported')});
import { claimDeviceCommands } from './command-lifecycle-service';
import { dispatchPendingCommandOutboxBatch } from './outbox-dispatcher';
import { reconcilePlaybackAuthorityBatch } from './playback-authority-reconciliation';
beforeEach(()=>{vi.clearAllMocks();state.transaction.mockRejectedValue(Error('owned transaction boundary'));});
describe('shared leases retain database transaction boundaries without protected time admission',()=>{
 for(const [name,operation] of [['command claim',()=>claimDeviceCommands('11111111-1111-4111-8111-111111111111')],['outbox claim',()=>dispatchPendingCommandOutboxBatch({force:true})],['authority repair',()=>reconcilePlaybackAuthorityBatch(1)]] as const){
  it(name,async()=>{await expect(operation()).rejects.toThrow('owned transaction boundary');expect(state.transaction).toHaveBeenCalled();expect(state.updates).not.toHaveBeenCalled();});
 }
});
