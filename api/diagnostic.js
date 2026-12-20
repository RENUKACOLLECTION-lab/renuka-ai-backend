
module.exports = function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  let body;

  try {
    body = req.body;
  } catch (error) {
    console.error("BODY PARSE TEST:", error);
    return res.status(400).json({
      test: "body-parser-failed",
      message: error.message
    });
  }

  return res.status(200).json({
    test: "body-parser-passed",
    bodyType: typeof body,
    body
  });
};
