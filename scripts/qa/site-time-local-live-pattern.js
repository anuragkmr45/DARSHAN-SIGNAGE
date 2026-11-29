// Generated QA tab only. No desktop, camera or microphone inputs.
(() => {
 const canvas=document.querySelector('canvas'),g=canvas.getContext('2d');let n=0,mode='dynamic',timer,audio,oscillator,gain;
 function draw(){g.fillStyle=n++%2?'#ff2200':'#0066ff';g.fillRect(0,0,canvas.width,canvas.height);g.fillStyle='white';g.font='bold 54px sans-serif';g.fillText('DARSHAN OWNED LIVE QA',70,240);g.fillText(`Synthetic frame ${n} / ${mode}`,70,370);}
 function setMode(value){if(!['dynamic','lowfps','static'].includes(value))throw Error('Owned pattern mode');clearInterval(timer);mode=value;draw();if(mode!=='static')timer=setInterval(draw,mode==='lowfps'?1000:100);}
 async function audioStart(){if(oscillator)return;audio=new AudioContext();await audio.resume();oscillator=audio.createOscillator();gain=audio.createGain();oscillator.frequency.value=440;gain.gain.value=.025;oscillator.connect(gain).connect(audio.destination);oscillator.start();}
 async function audioStop(){oscillator?.stop();oscillator=undefined;await audio?.close();audio=undefined;}
 window.ownedPattern={setMode,audioStart,audioStop,snapshot:()=>({mode,syntheticFrames:n,audioRunning:audio?.state==='running'})};
 for(const button of document.querySelectorAll('[data-mode]'))button.addEventListener('click',()=>setMode(button.dataset.mode));
 document.querySelector('#qa-tone-on')?.addEventListener('click',()=>void audioStart());document.querySelector('#qa-tone-off')?.addEventListener('click',()=>void audioStop());
 window.addEventListener('beforeunload',()=>void audioStop());setMode('dynamic');
})();
