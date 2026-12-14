// This helper is inlined separately in the two content worlds by the local build.
// No MediaElementAudioSourceNode, speaker rerouting, file reads or recording.
async function fingerprint(el: HTMLMediaElement | undefined, signal: AbortSignal): Promise<Envelope> {
  const fail = (error: string) => ({ error, start: 0, values: [] })
  if (!el || el.paused || el.playbackRate !== 1 || document.hidden)
    return fail('需两端可见并以 1× 播放')
  if (el.mediaKeys) return fail('受保护的媒体，已跳过匹配')
  let ctx: AudioContext | undefined, stream: MediaStream | undefined
  try {
    const capturable = el as HTMLMediaElement & { captureStream?: () => MediaStream }
    stream = capturable.captureStream?.()
    if (!stream?.getAudioTracks().length) return fail('无可用音轨')
    for (const video of stream.getVideoTracks()) video.stop()
    ctx = new AudioContext()
    if (ctx.state !== 'running') {
      await Promise.race([ctx.resume(), new Promise((resolve) => setTimeout(resolve, 700))])
      if (String(ctx.state) !== 'running') return fail('浏览器未允许音频分析')
    }
    const node = ctx.createMediaStreamSource(stream)
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 2048
    node.connect(analyser)
    const samples = new Float32Array(analyser.fftSize)
    const start = el.currentTime,
      values: number[] = []
    let previous = start,
      wall = performance.now()
    while (values.length < 320) {
      if (
        signal.aborted ||
        el.mediaKeys ||
        el.paused ||
        el.seeking ||
        document.hidden ||
        el.playbackRate !== 1
      )
        return fail('播放条件变化，已取消')
      const t = el.currentTime
      if (t < previous - 0.02 || t - previous > 0.19 || performance.now() - wall > 20500)
        return fail('播放不连续')
      previous = t
      const i = Math.round((t - start) * 20)
      if (i >= values.length) {
        analyser.getFloatTimeDomainData(samples)
        let sum = 0
        for (let j = 0; j < samples.length; j++) sum += samples[j] * samples[j]
        const level = Math.round(10 * Math.log10(1e-8 + sum / samples.length))
        while (values.length < i) values.push(values.at(-1) ?? level)
        values.push(level)
      }
      if (values.length > 40 && Math.max(...values) < -74) return fail('读到静音或不可访问的音轨')
      await new Promise((resolve) => setTimeout(resolve, 24))
    }
    return { start, values, error: '' }
  } catch {
    return fail('音轨不可用，已停止匹配')
  } finally {
    stream?.getTracks().forEach((track) => track.stop())
    if (ctx) void ctx.close().catch(() => {})
  }
}
