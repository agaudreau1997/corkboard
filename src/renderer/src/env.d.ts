// Vite's `?worker` imports: a module's default export is a Worker class built from that file.
declare module '*?worker' {
  const WorkerClass: { new (): Worker }
  export default WorkerClass
}
