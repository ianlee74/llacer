// In the place of a part of the app that's still loading, or couldn't (lazyViews.ts): the connection
// dropped, or llacer was updated since this page opened and the file is gone. A reload settles both.
export function LoadPart({ failed }: { failed?: boolean }) {
  return failed
    ? <div className="banner err load-part" role="alert">This part of llacer couldn't load. <button type="button" className="linkbtn" onClick={() => location.reload()}>Reload</button></div>
    : <div className="load-part" aria-busy="true"><div className="skel" /></div>;
}
