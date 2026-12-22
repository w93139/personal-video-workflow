// Runs in the signed-in Qijing tab. Decode the delivered file, not a thumbnail.
export async function probeMedia({origin, kind, url, preview}) {
  if (location.origin !== origin) return {error:'页面已离开奇镜。'}
  const media = document.createElement(kind === 'image' ? 'img' : 'video')
  const review=preview?.review===true
  const timeout = AbortSignal.timeout(review?32000:18000)
  function thumbnail(width,height) {
    if (!preview) return {}
    try {
      const canvas=document.createElement('canvas'), scale=Math.min(1,(review?(kind==='image'?1800:800):640)/Math.max(width,height))
      canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale)
      canvas.getContext('2d').drawImage(media,0,0,canvas.width,canvas.height)
      return {thumbnail:canvas.toDataURL('image/jpeg',.89).split(',')[1]}
    } catch { return {previewUnavailable:true} }
  }
  if (preview) media.crossOrigin='anonymous'
  function wait(event) {
    return new Promise((resolve,reject) => {
      if (timeout.aborted) return reject(Error('timeout'))
      const stage=new AbortController(),opts={once:true,signal:stage.signal}
      const finish=()=>{stage.abort();resolve()}
      const fail=()=>{stage.abort();reject(Error('media'))}
      media.addEventListener(event,finish,opts)
      media.addEventListener('error',fail,opts)
      timeout.addEventListener('abort',fail,opts)
    })
  }
  try {
    if (kind === 'image') {
      const ready = wait('load'); media.src = url; await ready
      if (review) {
        const width=media.naturalWidth,height=media.naturalHeight
        return {data:{width,height,frames:[{data:thumbnail(width,height).thumbnail}]}}
      }
      return {data:{width:media.naturalWidth,height:media.naturalHeight,...thumbnail(media.naturalWidth,media.naturalHeight)}}
    }
    media.muted=true; media.playsInline=true; media.preload='auto'
    const loaded = wait('loadeddata'); media.src=url; await loaded
    if (review) {
      const seconds=media.duration,width=media.videoWidth,height=media.videoHeight,frames=[]
      const times=preview.times??Array.from({length:8},(_,i)=>Math.round((seconds-.1)*1000*i/7)/1000)
      for (const time of times) {
        if (time>=seconds) throw Error('time')
        if (time!==media.currentTime) {
          const seek=wait('seeked');media.currentTime=time;await seek
        }
        if (media.readyState<2 || Math.abs(media.currentTime-time)>.05) throw Error('seek')
        frames.push({time:media.currentTime,data:thumbnail(width,height).thumbnail})
      }
      return {data:{width,height,seconds,frames}}
    }
    await media.play()
    const goal=Math.min(5,media.duration-.1)
    while (media.currentTime < goal && !media.ended && !timeout.aborted) await wait('timeupdate')
    return {data:{width:media.videoWidth,height:media.videoHeight,seconds:media.duration,...thumbnail(media.videoWidth,media.videoHeight),
      played:goal>0 && media.currentTime>=goal && !media.error,advancedTo:media.currentTime}}
  } catch { return {error:'媒体暂时无法解码或播放，请稍后重新检查。'} }
  finally { if (kind === 'video') media.pause(); media.removeAttribute('src') }
}
