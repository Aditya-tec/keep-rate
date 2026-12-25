/** Vite's "?worker&url" import: the URL of the built worker script. */
declare module '*?worker&url' {
  const url: string;
  export default url;
}

/** Folder selection, which Astro's element types do not list. */
declare namespace astroHTML.JSX {
  interface InputHTMLAttributes {
    webkitdirectory?: boolean;
  }
}
