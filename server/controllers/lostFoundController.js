const fs = require("fs");
const path = require("path");
const LostFound = require("../models/LostFound");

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

function sanitizeExternalImageUrl(rawUrl) {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("/uploads/") ||
    trimmed.startsWith("/api/lost-found/")
  ) {
    return trimmed;
  }
  return "";
}

// Get Lost & Found items with filtering & search
const getLostFoundItems = async (req, res) => {
  try {
    const { q, type, category, status, myListings } = req.query;
    const filter = {};

    // By default, only show active listings unless specifically asked for resolved or all
    if (status) {
      if (status !== "all") {
        filter.status = status;
      }
    } else if (myListings === "true") {
      // For personal listings, show both active and resolved unless filtered
    } else {
      filter.status = "active";
    }

    if (type && (type === "lost" || type === "found")) {
      filter.type = type;
    }

    if (category && category !== "All") {
      filter.category = category;
    }

    if (myListings === "true" && req.user) {
      filter.postedBy = req.user._id;
    }

    if (q && typeof q === "string" && q.trim()) {
      const rawQ = q.trim();
      const escaped = rawQ.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      filter.$or = [
        { title: { $regex: escaped, $options: "i" } },
        { description: { $regex: escaped, $options: "i" } },
        { location: { $regex: escaped, $options: "i" } },
        { category: { $regex: escaped, $options: "i" } },
        { brand: { $regex: escaped, $options: "i" } },
        { itemColor: { $regex: escaped, $options: "i" } },
      ];
    }

    const items = await LostFound.find(filter)
      .populate("postedBy", "name email role profilePicture avatar college branch course")
      .sort({ createdAt: -1 });

    res.status(200).json({
      items,
      total: items.length,
    });
  } catch (error) {
    console.error("Get Lost & Found Error:", error);
    res.status(500).json({
      message: "Unable to fetch Lost & Found items.",
    });
  }
};

// Get single Lost & Found item by ID
const getLostFoundById = async (req, res) => {
  try {
    const { id } = req.params;
    const item = await LostFound.findById(id).populate(
      "postedBy",
      "name email role profilePicture avatar college branch course"
    );

    if (!item) {
      return res.status(404).json({
        message: "Lost & Found item not found.",
      });
    }

    res.status(200).json({
      item,
    });
  } catch (error) {
    if (error.name === "CastError") {
      return res.status(404).json({ message: "Lost & Found item not found." });
    }
    console.error("Get Lost & Found By ID Error:", error);
    res.status(500).json({
      message: "Unable to fetch item details.",
    });
  }
};

// Serve Lost & Found image directly from database (with safe fallback to disk for legacy uploads)
const getLostFoundImage = async (req, res) => {
  try {
    const { id } = req.params;
    const item = await (
      typeof LostFound.findByIdWithImage === "function"
        ? LostFound.findByIdWithImage(id)
        : LostFound.findById(id).select("+imageData +imageContentType")
    );

    if (!item) {
      return res.status(404).json({ message: "Image not found." });
    }

    if (item.imageData) {
      let buffer = null;
      if (Buffer.isBuffer(item.imageData)) {
        buffer = item.imageData;
      } else if (item.imageData.buffer) {
        buffer = Buffer.from(item.imageData.buffer);
      } else if (typeof item.imageData === "string") {
        buffer = Buffer.from(item.imageData, "base64");
      }

      if (buffer && buffer.length > 0) {
        res.set("Content-Type", item.imageContentType || "image/jpeg");
        res.set("Cache-Control", "public, max-age=86400");
        return res.send(buffer);
      }
    }

    if (typeof item.image === "string") {
      const parsedData = parseDataUrlImage(item.image);
      if (parsedData) {
        res.set("Content-Type", parsedData.contentType);
        res.set("Cache-Control", "public, max-age=86400");
        return res.send(parsedData.buffer);
      }

      if (item.image.startsWith("/uploads/")) {
        const cleanRel = item.image.split("?")[0].replace(/^\/+/, "");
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
  } catch (error) {
    if (error.name !== "CastError") {
      console.error("Get Lost & Found Image Error:", error);
    }
    return res.status(404).json({ message: "Image not found." });
  }
};

// Create a new Lost & Found report
const createLostFoundItem = async (req, res) => {
  try {
    const {
      title,
      description,
      type,
      category,
      location,
      date,
      itemColor,
      brand,
      identifyingDetails,
      contactPreference,
      college,
      branch,
      course,
      university,
    } = req.body;

    if (!title?.trim() || !description?.trim() || !type || !category || !location?.trim() || !date) {
      return res.status(400).json({
        message: "Title, description, type, category, location, and date are required.",
      });
    }

    if (type !== "lost" && type !== "found") {
      return res.status(400).json({
        message: "Type must be either 'lost' or 'found'.",
      });
    }

    const uploadedFile = readUploadedFileBuffer(req.file);
    const dataUrlImage = !uploadedFile ? parseDataUrlImage(req.body.image) : null;
    const inlineBinary = uploadedFile || dataUrlImage;

    const imageUrl = inlineBinary ? "" : sanitizeExternalImageUrl(req.body.image);

    const newItem = await LostFound.create({
      title: title.trim(),
      description: description.trim(),
      type,
      category,
      location: location.trim(),
      date: new Date(date),
      image: imageUrl,
      ...(inlineBinary
        ? {
            imageData: inlineBinary.buffer,
            imageContentType: inlineBinary.contentType,
          }
        : {}),
      postedBy: req.user._id,
      status: "active",
      itemColor: (itemColor || "").trim(),
      brand: (brand || "").trim(),
      identifyingDetails: (identifyingDetails || "").trim(),
      contactPreference: (contactPreference || "chat").trim(),
      college: (college || req.user.college || "").trim(),
      branch: (branch || req.user.branch || "").trim(),
      course: (course || "").trim(),
      university: (university || "").trim(),
    });

    if (inlineBinary) {
      await LostFound.findByIdAndUpdate(newItem._id, {
        image: `/api/lost-found/${newItem._id}/image`,
      });
    }

    const populated = await LostFound.findById(newItem._id).populate(
      "postedBy",
      "name email role profilePicture avatar college branch course"
    );

    res.status(201).json({
      message: "Listing created successfully.",
      item: populated,
    });
  } catch (error) {
    console.error("Create Lost & Found Error:", error);
    res.status(500).json({
      message: "Unable to create Lost & Found report.",
    });
  }
};

// Update existing Lost & Found report
const updateLostFoundItem = async (req, res) => {
  try {
    const { id } = req.params;
    const existing = await LostFound.findById(id);

    if (!existing) {
      return res.status(404).json({
        message: "Item not found.",
      });
    }

    const posterId = (existing.postedBy?._id || existing.postedBy)?.toString();
    if (posterId !== req.user._id.toString()) {
      return res.status(403).json({
        message: "You are not authorized to edit this listing.",
      });
    }

    const allowedStringFields = [
      "title",
      "description",
      "category",
      "location",
      "itemColor",
      "brand",
      "identifyingDetails",
      "contactPreference",
      "college",
      "branch",
      "course",
      "university",
    ];

    const updates = {};
    for (const field of allowedStringFields) {
      if (typeof req.body[field] === "string") {
        updates[field] = req.body[field].trim();
      }
    }

    if (req.body.type !== undefined) {
      if (req.body.type !== "lost" && req.body.type !== "found") {
        return res.status(400).json({ message: "Type must be either 'lost' or 'found'." });
      }
      updates.type = req.body.type;
    }

    if (updates.title !== undefined && !updates.title) {
      return res.status(400).json({ message: "Title cannot be empty." });
    }
    if (updates.description !== undefined && !updates.description) {
      return res.status(400).json({ message: "Description cannot be empty." });
    }
    if (updates.location !== undefined && !updates.location) {
      return res.status(400).json({ message: "Location cannot be empty." });
    }

    if (req.body.date) {
      updates.date = new Date(req.body.date);
    }

    const uploadedFile = readUploadedFileBuffer(req.file);
    const dataUrlImage = !uploadedFile ? parseDataUrlImage(req.body.image) : null;
    const inlineBinary = uploadedFile || dataUrlImage;

    if (inlineBinary) {
      updates.imageData = inlineBinary.buffer;
      updates.imageContentType = inlineBinary.contentType;
      updates.image = `/api/lost-found/${id}/image?v=${Date.now()}`;
    } else if (req.body.removeImage === "true" || req.body.removeImage === true || req.body.image === "") {
      updates.image = "";
      updates.imageData = null;
      updates.imageContentType = "";
    }

    const updated = await LostFound.findByIdAndUpdate(id, updates, {
      new: true,
      runValidators: true,
    }).populate("postedBy", "name email role profilePicture avatar college branch course");

    res.status(200).json({
      message: "Listing updated successfully.",
      item: updated,
    });
  } catch (error) {
    if (error.name === "CastError") {
      return res.status(404).json({ message: "Item not found." });
    }
    console.error("Update Lost & Found Error:", error);
    res.status(500).json({
      message: "Unable to update listing.",
    });
  }
};

// Resolve listing (mark as resolved / toggle)
const resolveLostFoundItem = async (req, res) => {
  try {
    const { id } = req.params;
    const existing = await LostFound.findById(id);

    if (!existing) {
      return res.status(404).json({
        message: "Item not found.",
      });
    }

    const posterId = (existing.postedBy?._id || existing.postedBy)?.toString();
    if (posterId !== req.user._id.toString()) {
      return res.status(403).json({
        message: "You are not authorized to resolve this listing.",
      });
    }

    const requestedStatus = req.body?.status;
    const newStatus =
      requestedStatus === "active" || requestedStatus === "resolved"
        ? requestedStatus
        : existing.status === "resolved"
        ? "active"
        : "resolved";

    const updated = await LostFound.findByIdAndUpdate(
      id,
      { status: newStatus },
      { new: true }
    ).populate("postedBy", "name email role profilePicture avatar college branch course");

    res.status(200).json({
      message: `Listing marked as ${newStatus}.`,
      item: updated,
    });
  } catch (error) {
    if (error.name === "CastError") {
      return res.status(404).json({ message: "Item not found." });
    }
    console.error("Resolve Lost & Found Error:", error);
    res.status(500).json({
      message: "Unable to update listing status.",
    });
  }
};

// Delete listing
const deleteLostFoundItem = async (req, res) => {
  try {
    const { id } = req.params;
    const existing = await LostFound.findById(id);

    if (!existing) {
      return res.status(404).json({
        message: "Item not found.",
      });
    }

    const posterId = (existing.postedBy?._id || existing.postedBy)?.toString();
    if (posterId !== req.user._id.toString() && req.user.role !== "admin") {
      return res.status(403).json({
        message: "You are not authorized to delete this listing.",
      });
    }

    await LostFound.findByIdAndDelete(id);

    res.status(200).json({
      message: "Listing deleted successfully.",
      id,
    });
  } catch (error) {
    if (error.name === "CastError") {
      return res.status(404).json({ message: "Item not found." });
    }
    console.error("Delete Lost & Found Error:", error);
    res.status(500).json({
      message: "Unable to delete listing.",
    });
  }
};

module.exports = {
  getLostFoundItems,
  getLostFoundById,
  getLostFoundImage,
  createLostFoundItem,
  updateLostFoundItem,
  resolveLostFoundItem,
  deleteLostFoundItem,
};
