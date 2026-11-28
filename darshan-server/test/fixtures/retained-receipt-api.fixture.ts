// Explicitly opted-in disposable API process; no real player/profile access.
import { initializeDatabase, closeDatabase } from '@/db';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { assertOrdinaryAuthorityReady } from '@/services/ordinary-authority-epoch';
import { initializeJobs, stopJobs } from '@/jobs';
import { createServer } from '@/server';
if(!process.send||process.env.TAKE_DOWN_RETAINED_RECEIPT_TEST!=='1')throw new Error('Owned retained-receipt fixture only');
assertDedicatedTestDatabase(process.env.DATABASE_URL!,'Retained receipt API');
await initializeDatabase();await assertOrdinaryAuthorityReady();
// Real telemetry queue, no handlers/workers and no object store/network sink.
await initializeJobs();
const server=await createServer({startOutboxDispatcher:false,startAuthorityReconciliation:false,startAvailabilityMonitor:false});
await server.listen({host:'127.0.0.1',port:0});
process.send({ready:true,pid:process.pid,port:(server.server.address() as {port:number}).port});
let closing=false;
const close=async()=>{if(closing)return;closing=true;await server.close();await stopJobs();await closeDatabase();process.disconnect();};
process.on('message',message=>{if((message as {action?:string})?.action==='shutdown')void close();});
process.on('SIGTERM',()=>void close());
