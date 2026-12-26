import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { digest } from './playback-identity'

// Strict equivalence to an approved timeline. Container labels and a derived
// average AAC bit rate can change on remux; never discard a packet, timestamp,
// display transform, codec configuration, chapter, channel or track mapping.
export async function timelineProof(file:string) {
  const {stdout} = await promisify(execFile)('ffprobe', [
    '-v','error','-protocol_whitelist','file','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2',
    '-show_data_hash','sha256','-show_streams','-show_packets','-show_chapters',
    '-show_entries','packet=stream_index,pts,dts,duration,size,flags,data_hash:format=start_time,duration',
    '-of','json',file,
  ], {encoding:'utf8',timeout:120000,maxBuffer:16*1024*1024})
  const data = JSON.parse(stdout)
  if (!Array.isArray(data.streams) || !data.streams.length || !Array.isArray(data.packets) ||
      !data.packets.length || !data.format?.duration) throw new Error('Missing presentation data')
  const tracks = data.streams.map((stream:Record<string,unknown>, i:number) => {
    if (stream.index !== i || !stream.time_base || !stream.extradata_hash ||
        !['video','audio'].includes(String(stream.codec_type))) throw new Error('Unsupported presentation track')
    if (stream.codec_name === 'aac') delete stream.bit_rate
    return {stream, packets:[] as unknown[]}
  })
  for (const packet of data.packets) {
    const track = tracks[packet.stream_index]
    if (!track || !/^SHA256:[a-f0-9]{64}$/.test(packet.data_hash) ||
      !Number.isSafeInteger(packet.pts) || !Number.isSafeInteger(packet.dts) ||
      !Number.isSafeInteger(packet.duration) || !(Number(packet.size)>0)) throw new Error('Unverified packet')
    track.packets.push(packet)
  }
  for (const track of tracks) {
    if (Number(track.stream.nb_frames) !== track.packets.length) throw new Error('Missing packets')
  }
  return digest(JSON.stringify([data.format,data.chapters,tracks]))
}
