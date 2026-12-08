// Files imported with `with { type: 'file' }`: their path (inside WingSpeak.exe once compiled).
declare module '*.dll' {
  const path: string;
  export default path;
}
declare module '*.ico' {
  const path: string;
  export default path;
}
