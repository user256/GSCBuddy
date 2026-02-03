// content.js
async function parseXmlSitemap(xmlText) {
  return new Promise((resolve, reject) => {
    const parser = new xml2js.Parser();
    parser.parseString(xmlText, (err, result) => {
      if (err) {
        reject(err);
      } else {
        const urls = result.urlset.url.map(u => u.loc[0]);
        resolve(urls);
      }
    });
  });
}