// Only a new hint restarts its reading time. The recording and animation have
// their own lifetimes.
function createWhaleHint(render) {
  let timer;
  return text => {
    clearTimeout(timer);
    render(text);
    if (text) timer = setTimeout(() => render(''), 5000);
  };
}
