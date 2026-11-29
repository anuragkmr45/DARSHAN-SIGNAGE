process.env['TZ'] ||= 'UTC';
process.setMaxListeners(20);
export {};

const [{ createLogger }, { resolveProcessRole }, runtimeBootstrap] = await Promise.all([
  import('@/utils/logger'),
  import('@/runtime/process-role'),
  import('@/runtime/bootstrap'),
]);

const { startRuntime, stopRuntime } = runtimeBootstrap;
type RuntimeContext = import('@/runtime/bootstrap').RuntimeContext;

const logger = createLogger('main');

async function main() {
  try {
    const role = resolveProcessRole();
    logger.info({ role }, 'Starting runtime');
    const startup=new AbortController();let runtime:RuntimeContext|undefined;
    const cancelStartup=()=>startup.abort();process.once('SIGTERM',cancelStartup);process.once('SIGINT',cancelStartup);
    try{runtime=await startRuntime(role,{signal:startup.signal});}
    catch(error){if(startup.signal.aborted){process.exit(0);}throw error;}
    finally{process.off('SIGTERM',cancelStartup);process.off('SIGINT',cancelStartup);}

    // Graceful shutdown
    const shutdown = async (signal: 'SIGTERM' | 'SIGINT', runtime: RuntimeContext) => {
      logger.info({ role: runtime.role, signal }, 'Shutdown signal received');
      await stopRuntime(runtime);
      process.exit(0);
    };

    process.on('SIGTERM', async () => {
      await shutdown('SIGTERM', runtime!);
    });

    process.on('SIGINT', async () => {
      await shutdown('SIGINT', runtime!);
    });
  } catch (error) {
    logger.error(error, 'Fatal error during startup');
    process.exit(1);
  }
}

main();
