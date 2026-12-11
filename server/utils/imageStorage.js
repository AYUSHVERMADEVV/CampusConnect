const fs = require("fs");
const path = require("path");

const ALLOWED_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

function readUploadedFileBuffer(file) {
  if (!file) return null;
  if (file.buffer && Buffer.isBuffer(file.buffer)) {
    return {
      buffer: file.buffer,
      contentType: file.mimetype || "image/jpeg",
    };
  }
  if (file.path && fs.existsSync(file.path)) {
    const buffer = fs.readFileSync(file.path);
    try {
      fs.unlinkSync(file.path);
    } catch (_) {
      // ignore temp cleanup failure
    }
    return {
      buffer,
      contentType: file.mimetype || "image/jpeg",
    };
  }
  return null;
}

function parseDataUrlImage(dataUrl) {
  if (typeof dataUrl !== "string") return null;
  const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  const contentType = match[1];
  if (!ALLOWED_IMAGE_MIMES.has(contentType)) return null;
  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length || buffer.length > 5 * 1024 * 1024) return null;
  return { buffer, contentType };
}

function sanitizeExternalImageUrl(rawUrl, apiPrefix = "") {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("/uploads/") ||
    (apiPrefix && trimmed.startsWith(apiPrefix))
  ) {
    return trimmed;
  }
  return "";
}

function extractBuffer(rawData) {
  if (!rawData) return null;
  if (Buffer.isBuffer(rawData)) return rawData;
  if (rawData.buffer) return Buffer.from(rawData.buffer);
  if (typeof rawData === "string") return Buffer.from(rawData, "base64");
  return null;
}

function sendStoredImage(
  res,
  doc,
  {
    dataField = "imageData",
    typeField = "imageContentType",
    urlField = "image",
  } = {}
) {
  if (!doc) {
    return res.status(404).json({ message: "Image not found." });
  }

  const buffer = extractBuffer(doc[dataField]);
  if (buffer && buffer.length > 0) {
    res.set("Content-Type", doc[typeField] || "image/jpeg");
    res.set("Cache-Control", "public, max-age=86400");
    return res.send(buffer);
  }

  const rawUrl = doc[urlField];
  if (typeof rawUrl === "string") {
    const parsedData = parseDataUrlImage(rawUrl);
    if (parsedData) {
      res.set("Content-Type", parsedData.contentType);
      res.set("Cache-Control", "public, max-age=86400");
      return res.send(parsedData.buffer);
    }

    if (rawUrl.startsWith("/uploads/")) {
      const cleanRel = rawUrl.split("?")[0].replace(/^\/+/, "");
      const baseDir1 = path.resolve(__dirname, "..", "uploads");
      const baseDir2 = path.resolve(__dirname, "..", "..", "uploads");
      const candidate1 = path.resolve(__dirname, "..", cleanRel);
      const candidate2 = path.resolve(__dirname, "..", "..", cleanRel);

      if (candidate1.startsWith(baseDir1 + path.sep) && fs.existsSync(candidate1)) {
        return res.sendFile(candidate1);
      }
      if (candidate2.startsWith(baseDir2 + path.sep) && fs.existsSync(candidate2)) {
        return res.sendFile(candidate2);
      }
    }
  }

  return res.status(404).json({ message: "Image not found." });
}

module.exports = {
  readUploadedFileBuffer,
  parseDataUrlImage,
  sanitizeExternalImageUrl,
  sendStoredImage,
};
