const Post = require("../models/Post");
const Comment = require("../models/Comment");
const Community = require("../models/Community");
const { createNotification } = require("./notificationController");
const {
  readUploadedFileBuffer,
  parseDataUrlImage,
  sanitizeExternalImageUrl,
  sendStoredImage,
} = require("../utils/imageStorage");

const createPost = async (req, res) => {
  try {
    const { title, content, category, community } = req.body;

    if (!title || !content) {
      return res.status(400).json({
        message: "Title and content are required",
      });
    }

    let communityId = null;
    if (community) {
      const communityDoc = await Community.findById(community);
      if (!communityDoc) {
        return res.status(404).json({
          message: "Community not found",
        });
      }

      const userIdStr = req.user._id.toString();
      const members = communityDoc.members || [];
      const isMember = members.some(
        (m) => (m?._id || m)?.toString() === userIdStr
      );

      if (!isMember) {
        return res.status(403).json({
          message: "You must join this community before posting",
        });
      }

      communityId = communityDoc._id;
    }

    const uploadedFile = readUploadedFileBuffer(req.file);
    const dataUrlImage = !uploadedFile
      ? parseDataUrlImage(req.body.imageUrl || req.body.image)
      : null;
    const inlineBinary = uploadedFile || dataUrlImage;
    const externalUrl = inlineBinary
      ? ""
      : sanitizeExternalImageUrl(req.body.imageUrl || req.body.image, "/api/posts/");

    const post = await Post.create({
      title,
      content,
      category: category || "general",
      community: communityId,
      imageUrl: externalUrl,
      ...(inlineBinary
        ? {
            imageData: inlineBinary.buffer,
            imageContentType: inlineBinary.contentType,
          }
        : {}),
      author: req.user._id,
    });

    if (inlineBinary) {
      const storedUrl = `/api/posts/${post._id}/image`;
      await Post.findByIdAndUpdate(post._id, { imageUrl: storedUrl });
      post.imageUrl = storedUrl;
    }

    const populatedPost = await Post.findById(post._id)
      .populate("author", "name email role profilePicture")
      .populate("community", "name category type avatar");

    res.status(201).json({
      message: "Post created successfully",
      post: populatedPost || post,
    });
  } catch (error) {
    console.error("Create Post Error:", error.message);

    res.status(500).json({
      message: "Server error",
    });
  }
};
const searchPosts = async (req, res) => {
  try {
    const rawQuery = typeof req.query.q === "string" ? req.query.q.trim() : "";

    if (!rawQuery) {
      return res.status(200).json({ posts: [] });
    }

    const escapedQuery = rawQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const posts = await Post.find({
      $or: [
        { title: { $regex: escapedQuery, $options: "i" } },
        { content: { $regex: escapedQuery, $options: "i" } },
        { category: { $regex: escapedQuery, $options: "i" } },
      ],
    })
      .populate("author", "name email role profilePicture")
      .sort({ createdAt: -1 })
      .limit(20);

    res.status(200).json({
      posts,
    });
  } catch (error) {
    console.error("Search Posts Error:", error);

    res.status(500).json({
      message: "Unable to search posts.",
    });
  }
};
const getPosts = async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;

    const skip = (page - 1) * limit;

    const query = {};
    if (req.query.community) {
      query.community = req.query.community;
    }

    const posts = await Post.find(query)
      .populate("author", "name email role profilePicture")
      .populate("community", "name category type avatar")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    const currentUserId = req.user?._id?.toString();

    const postsWithLikeStatus = posts.map((post) => {
      const postData = post.toObject();

      return {
  ...postData,
  likesCount: postData.likes.length,
  isLiked: currentUserId
    ? postData.likes.some((like) => like.toString() === currentUserId)
    : false,
  isSaved: currentUserId
    ? postData.savedBy?.some(
        (userId) => userId.toString() === currentUserId
      )
    : false,
};
    });

    const totalPosts = await Post.countDocuments();

    res.status(200).json({
      page,
      limit,
      totalPosts,
      totalPages: Math.ceil(totalPosts / limit),
      posts: postsWithLikeStatus,
    });
  } catch (error) {
    console.error("Get Posts Error:", error.message);

    res.status(500).json({
      message: "Server error",
    });
  }
};
const getSinglePost = async (req, res) => {
  try {
    const { id } = req.params;

    const post = await Post.findById(id)
      .populate("author", "name email role profilePicture");

    if (!post) {
      return res.status(404).json({
        message: "Post not found",
      });
    }

    res.status(200).json({
      post,
    });
  } catch (error) {
    console.error("Get Single Post Error:", error.message);

    res.status(500).json({
      message: "Server error",
    });
  }
};

const getPostImage = async (req, res) => {
  try {
    const { id } = req.params;
    const post = await (
      typeof Post.findByIdWithImage === "function"
        ? Post.findByIdWithImage(id)
        : Post.findById(id).select("+imageData +imageContentType imageUrl")
    );

    return sendStoredImage(res, post, {
      dataField: "imageData",
      typeField: "imageContentType",
      urlField: "imageUrl",
    });
  } catch (error) {
    if (error.name !== "CastError") {
      console.error("Get Post Image Error:", error.message);
    }
    return res.status(404).json({ message: "Image not found." });
  }
};

const toggleLikePost = async (req, res) => {
  try {
    const post = await Post.findById(req.params.id);

    if (!post) {
      return res.status(404).json({
        message: "Post not found",
      });
    }

    const userId = req.user._id.toString();

    const alreadyLiked = post.likes.some(
      (like) => like.toString() === userId
    );

    if (alreadyLiked) {
      // Unlike
      post.likes = post.likes.filter(
        (like) => like.toString() !== userId
      );
    } else {
      // Like
      post.likes.push(req.user._id);
    }

    await post.save();

    if (!alreadyLiked) {
      const authorId = post.author?._id || post.author;
      if (authorId) {
        createNotification({
          recipient: authorId,
          sender: req.user._id,
          type: "like",
          post: post._id,
        }).catch((err) => console.error("Notification like error:", err.message));
      }
    }

    res.status(200).json({
      message: alreadyLiked
        ? "Post unliked successfully"
        : "Post liked successfully",
      likesCount: post.likes.length,
      isLiked: !alreadyLiked,
    });
  } catch (error) {
    console.error("Like Post Error:", error.message);

    res.status(500).json({
      message: "Server error",
    });
  }
};
const toggleSavePost = async (req, res) => {
  try {
    const { id } = req.params;

    const post = await Post.findById(id);

    if (!post) {
      return res.status(404).json({
        message: "Post not found",
      });
    }

    const userId = req.user._id;

    const alreadySaved = post.savedBy.some(
      (user) => user.toString() === userId.toString()
    );

    if (alreadySaved) {
      post.savedBy = post.savedBy.filter(
        (user) => user.toString() !== userId.toString()
      );
    } else {
      post.savedBy.push(userId);
    }

    await post.save();

    res.status(200).json({
      message: alreadySaved
        ? "Post removed from saved posts"
        : "Post saved successfully",
      isSaved: !alreadySaved,
      savedCount: post.savedBy.length,
    });
  } 
  catch (error) {
    console.error("Toggle Save Post Error:", error.message);
    res.status(500).json({
      message: "Unable to save post. Please try again.",
    });
  }
};
const getSavedPosts = async (req, res) => {
  try {
    const posts = await Post.find({
      savedBy: req.user._id,
    })
      .populate("author", "name email role profilePicture")
      .sort({ createdAt: -1 });

    res.status(200).json({
      posts,
    });
  } catch (error) {
    console.error("Get Saved Posts Error:", error.message);

    res.status(500).json({
      message: "Server error",
    });
  }
};
const deletePost = async (req, res) => {
  try {
    const { id } = req.params;

    const post = await Post.findById(id);

    if (!post) {
      return res.status(404).json({
        message: "Post not found",
      });
    }

    // Only post author or admin can delete
    const postAuthorId = (post.author?._id || post.author)?.toString();
    const isAuthor = Boolean(postAuthorId && postAuthorId === req.user._id.toString());

    const isAdmin = req.user.role === "admin";

    if (!isAuthor && !isAdmin) {
      return res.status(403).json({
        message: "Not authorized to delete this post",
      });
    }

    await Post.findByIdAndDelete(id);

    // Delete all comments belonging to this post
    await Comment.deleteMany({ post: id });

    res.status(200).json({
      message: "Post deleted successfully",
    });
  } catch (error) {
    console.error("Delete Post Error:", error.message);

    res.status(500).json({
      message: "Server error",
    });
  }
};
const updatePost = async (req, res) => {
  try {
    const { id } = req.params;
    const { title, content, category } = req.body;

    const post = await Post.findById(id);

    if (!post) {
      return res.status(404).json({
        message: "Post not found",
      });
    }

    // Only post author or admin can update
    const postAuthorId = (post.author?._id || post.author)?.toString();
    const isAuthor = Boolean(postAuthorId && postAuthorId === req.user._id.toString());

    const isAdmin = req.user.role === "admin";

    if (!isAuthor && !isAdmin) {
      return res.status(403).json({
        message: "Not authorized to update this post",
      });
    }

    // Update only provided fields
    if (title !== undefined) post.title = title;
    if (content !== undefined) post.content = content;
    if (category !== undefined) post.category = category;

    await post.save();

    await post.populate("author", "name email role profilePicture");

    res.status(200).json({
      message: "Post updated successfully",
      post,
    });
  } catch (error) {
    console.error("Update Post Error:", error.message);

    res.status(500).json({
      message: "Server error",
    });
  }
};
module.exports = {
  createPost,
  getPosts,
  getSinglePost,
  getPostImage,
  toggleLikePost,
  toggleSavePost,
  searchPosts,
  getSavedPosts,
  deletePost,
  updatePost,
};
