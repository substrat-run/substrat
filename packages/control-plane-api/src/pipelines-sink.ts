/**
 * The Pipelines event sink moved to the kernel (K-74), so the platform's delivery broker can write the
 * lake from the app's own script with the same row shape the control plane's drain writes. Re-exported
 * here under its former names, for the control plane and the directory's sink.
 */
export {
  pipelineMisfit,
  createPipelinesEventSink,
  PIPELINES_MAX_REQUEST_BYTES as MAX_REQUEST_BYTES,
  pipelineRowBytes as byteLength,
  sendPacked,
  type EventRowShape,
  type PipelineColumn,
} from '@substrat-run/kernel';
