import { beforeEach,describe,expect,it,vi } from 'vitest';
const state=vi.hoisted(()=>({offset:60000,transaction:vi.fn(),updates:vi.fn(),execute:vi.fn()}));
vi.mock('@/db',async()=>({schema:await vi.importActual('@/db/schema'),registerDatabaseShutdownHook:()=>{},getDatabase:()=>({execute:state.execute,transaction:state.transaction,update:state.updates})}));
vi.mock('@/realtime/device-gateway',()=>({sendDeviceNotification:vi.fn()}));
vi.mock('@/services/site-time-health',()=>({assertSiteTimeHealthy:()=>({schema_version:1,status:'healthy',reason:'MEASURED',expected_source:'192.0.2.10',actual_source:'192.0.2.10',offset_ms:0,error_bound_ms:1,sample_age_ms:0,utc_accuracy:'site-relative',config_revision:'fixture-v1',retry_after_ms:5000})}));
import { claimDeviceCommands } from './command-lifecycle-service';
import { dispatchPendingCommandOutboxBatch } from './outbox-dispatcher';
import { reconcilePlaybackAuthorityBatch } from './playback-authority-reconciliation';
beforeEach(()=>{vi.clearAllMocks();state.execute.mockImplementation(async()=>({rows:[{database_epoch_ms:String(Date.now()+state.offset)}]}));});
describe('actual shared lease entrypoints deny independently skewed database time before mutation',()=>{
 for(const [name,operation] of [['command claim',()=>claimDeviceCommands('11111111-1111-4111-8111-111111111111')],['outbox claim',()=>dispatchPendingCommandOutboxBatch({force:true})],['authority/repair lease',()=>reconcilePlaybackAuthorityBatch(1)]] as const){
  it.each([-86400000,86400000])(`${name}: database offset %i cannot acquire or reclaim a lease`,async offset=>{state.offset=offset;await expect(operation()).rejects.toMatchObject({statusCode:503,code:'TIME_SYNC_REQUIRED'});expect(state.execute).toHaveBeenCalledTimes(1);expect(state.transaction).not.toHaveBeenCalled();expect(state.updates).not.toHaveBeenCalled();});
 }
});
