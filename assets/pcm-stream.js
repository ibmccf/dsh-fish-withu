/** Raw PCM16 mono helpers for the MiniMax streaming TTS path. */

/** Reassemble 16-bit little-endian samples across arbitrary network chunk boundaries. */
export function createPcm16Decoder() {
  let carry = null
  function push(chunk) {
    let bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk)
    if (carry) {
      const joined = new Uint8Array(carry.length + bytes.length)
      joined.set(carry)
      joined.set(bytes, carry.length)
      bytes = joined
      carry = null
    }
    if (bytes.length % 2) {
      carry = bytes.slice(bytes.length - 1)
      bytes = bytes.subarray(0, bytes.length - 1)
    }
    if (!bytes.length) return new Float32Array(0)
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const samples = new Float32Array(bytes.length / 2)
    for (let index = 0; index < samples.length; index++) samples[index] = view.getInt16(index * 2, true) / 32768
    return samples
  }
  return {
    push,
    /** Half a sample still waiting for the next chunk. */
    get pending() { return carry !== null },
  }
}

/** Wrap raw PCM16 bytes in a WAV container (used only when WebAudio is unavailable). */
export function encodePcmWav(pcm, rate, channels = 1) {
  const buffer = new ArrayBuffer(44 + pcm.length)
  const view = new DataView(buffer)
  const text = (offset, value) => { for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index)) }
  text(0, 'RIFF'); view.setUint32(4, 36 + pcm.length, true); text(8, 'WAVE')
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true)
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels * 2, true)
  view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true)
  text(36, 'data'); view.setUint32(40, pcm.length, true)
  new Uint8Array(buffer, 44).set(pcm)
  return new Blob([buffer], { type: 'audio/wav' })
}
