import React from 'react';
import {registerRoot, Composition, AbsoluteFill, useCurrentFrame} from 'remotion';
const Shot = () => <AbsoluteFill style={{background:'#081932',display:'flex',justifyContent:'center',alignItems:'center',fontFamily:'sans-serif',fontSize:35,color:'white'}}>本地剪辑 · {useCurrentFrame()}</AbsoluteFill>;
registerRoot(()=> <Composition id="Check" component={Shot} durationInFrames={12} fps={24} width={480} height={270}/>);
