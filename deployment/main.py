"""Unified verified operation front end; reuses the existing lifecycle engine.

Until an operation's actual adapter/qualification gates pass, admission must not
execute a legacy fresh installer as an updater or pretend a pure plan applies.
"""
import argparse,json,os,sys
from pathlib import Path
sys.dont_write_bytecode=True
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from deployment.contract import ACTIONS, ContractError, verify_inputs, validate_operation_intent
from deployment.capabilities import READ_ONLY_OPERATIONS, get_runtime_adapter
from deployment.discovery.inventory import collect_inventory
from deployment.discovery.admission import plan_operation

def main():
 p=argparse.ArgumentParser(description=__doc__)
 p.add_argument('--package',required=True);p.add_argument('--expected-manifest-sha256',required=True)
 p.add_argument('--trust-anchor',required=True);p.add_argument('--trust-anchor-sha256',required=True)
 p.add_argument('--operation',choices=ACTIONS,required=True)
 for name in ('authorization-ref','from-release','transaction-id','reset-confirmation','reset-scope-sha256'):p.add_argument('--'+name)
 a=p.parse_args()
 try:
  descriptor,trust=verify_inputs(a.package,'site/descriptor.json',a.expected_manifest_sha256,a.trust_anchor,a.trust_anchor_sha256)
  intent={'schema_version':1,'action':a.operation,**{key:descriptor[key] for key in ('site','environment','release')}}
  for name in ('authorization_ref','from_release','transaction_id','reset_confirmation','reset_scope_sha256'):
   if getattr(a,name) is not None:intent[name]=getattr(a,name)
  validate_operation_intent(intent,descriptor)
  inventory=collect_inventory(descriptor)
  result=plan_operation(intent,descriptor,inventory,trust)
  result['public_command']='deploy.sh';result['discovered_state']=inventory.get('state',inventory.get('classification'))
  result['installation_acceptance']='NOT RUN';result['desktop_playback']='NOT RUN'
  # Never route an unsupported action to the older fresh/replacement commands.
  # Future registrations must use the same source-bound registry checked by the
  # generator. No policy field or signed gate claim can create an implementation.
  if result['status']=='PASS' and a.operation not in READ_ONLY_OPERATIONS:
   adapter=get_runtime_adapter(a.operation)
   result=adapter(package_path=a.package,intent=intent,descriptor=descriptor,
                  inventory=inventory,trust_receipt=trust)
  print(json.dumps(result,indent=2));return 0 if result['status']=='PASS' else 2
 except OSError as error:
  print(json.dumps({'status':'BLOCKED','reason':'DISCOVERY_ACCESS_OR_TOOL_FAILURE','error_class':type(error).__name__,'runtime_actions_enabled':False}));return 2
 except ContractError as error:
  print(json.dumps({'status':'BLOCKED','reason':str(error),'runtime_actions_enabled':False}));return 2
if __name__=='__main__':raise SystemExit(main())
