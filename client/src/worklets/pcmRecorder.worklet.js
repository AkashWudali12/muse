class PcmRecorderProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0]
    const channel = input?.[0]

    if (channel && channel.length > 0) {
      this.port.postMessage({ samples: new Float32Array(channel) })
    }

    return true
  }
}

registerProcessor('pcm-recorder', PcmRecorderProcessor)
