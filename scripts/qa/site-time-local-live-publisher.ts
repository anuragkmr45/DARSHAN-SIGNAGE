// Build only against frozen candidate CMS source; no production source edits.
// QA shell uses the unmodified production API client/controller/media adapter.
import { LivePresenterController } from '../../darshan-cms/src/lib/livePresenterController';
import { browserPresenterMedia } from '../../darshan-cms/src/lib/livePresenterMedia';
import { apiClient } from '../../darshan-cms/src/api/apiClient';
import { loadCmsRuntimeConfig } from '../../darshan-cms/src/config/runtimeConfig';
declare global { interface Window { ownedLiveInit: (input:{actorId:string;occurrenceId:string;token:string})=>Promise<void>;ownedLiveSnapshot?:unknown;ownedLiveController?:LivePresenterController } }
const preview=document.querySelector('video')!;
const state=document.querySelector('pre')!;
let controller:LivePresenterController|undefined;
window.ownedLiveInit=async({actorId,occurrenceId,token})=>{
 if(controller)throw Error('One owned controller per document');
 window.__DARSHAN_CMS_RUNTIME_CONFIG__={cms:{api:{baseUrl:location.origin}}};
 await loadCmsRuntimeConfig();
 // Token remains in memory; do not put it in URLs, DOM, localStorage or logs.
 apiClient.setAuthTokenProvider(()=>token);
 controller=new LivePresenterController({actorId,occurrenceId,media:browserPresenterMedia,isSessionCurrent:()=>true});
 window.ownedLiveController=controller;
 controller.subscribe(value=>{
  const safe={phase:value.phase,mediaConnected:value.mediaConnected,publishAcknowledged:value.publishAcknowledged,localFrame:value.localFrame,message:value.message};
  window.ownedLiveSnapshot=safe;state.textContent=JSON.stringify(safe,null,2);
  const stream=controller!.getPreviewStream();if(preview.srcObject!==stream){preview.srcObject=stream;if(stream)void preview.play().catch(()=>{});}
 });
 preview.addEventListener('loadeddata',()=>{const value=controller!.getSnapshot();if(preview.videoWidth>0)controller!.localFrame(value.captureGeneration);});
 await controller.load();
};
document.querySelector('#choose')!.addEventListener('click',()=>void controller?.choose({microphone:false,capturedAudio:(document.querySelector('#captured-audio') as HTMLInputElement|null)?.checked===true}));
document.querySelector('#start')!.addEventListener('click',()=>void controller?.start());
document.querySelector('#stop')!.addEventListener('click',()=>void controller?.stop('Owned local Live QA complete'));
window.addEventListener('beforeunload',()=>controller?.dispose());
