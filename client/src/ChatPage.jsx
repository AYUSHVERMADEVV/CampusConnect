import React, { useEffect, useRef, useState } from "react";
import API from "./api";
import UserAvatar from "./UserAvatar";
import "./chat.css";

function formatMessageTime(dateStr) {
  if (!dateStr) return "";
  try {
    const date = new Date(dateStr);
    if (isNaN(date.getTime())) return "";
    return date.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function getDateKey(dateStr) {
  if (!dateStr) return "";
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function formatDateDivider(dateStr) {
  if (!dateStr) return "";
  const date = new Date(dateStr);
  if (isNaN(date.getTime())) return "";

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const msgDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((today - msgDay) / (1000 * 60 * 60 * 24));

  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return date.toLocaleDateString([], {
    day: "numeric",
    month: "short",
    year: date.getFullYear() !== now.getFullYear() ? "numeric" : undefined,
  });
}

function getUserId(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  const raw = value._id || value.id;
  return raw ? String(raw) : "";
}

function getUserEmail(value) {
  if (!value || typeof value !== "object") return "";
  return typeof value.email === "string" ? value.email.trim().toLowerCase() : "";
}

function ChatPage({ chatUser, currentUser, onBack, onProfileClick }) {
  const chatUserId = getUserId(chatUser);
  const currentUserId = getUserId(currentUser);
  const currentUserEmail = getUserEmail(currentUser);
  const chatUserEmail = getUserEmail(chatUser);

  const [messages, setMessages] = useState([]);
  const [inputText, setInputText] = useState("");
  const [loading, setLoading] = useState(() => Boolean(chatUserId));
  const [error, setError] = useState("");
  const [partnerTyping, setPartnerTyping] = useState(false);
  const messagesEndRef = useRef(null);
  const textareaRef = useRef(null);
  const typingTimerRef = useRef(null);
  const lastTypingEmitRef = useRef(0);
  const partnerTypingClearRef = useRef(null);

  const scrollToBottom = (behavior = "smooth") => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior });
    }
  };

  // Fetch conversation and mark as read on mount or when chatUser changes
  useEffect(() => {
    let isMounted = true;

    if (!chatUserId) {
      return;
    }

    setPartnerTyping(false);

    const markAsRead = async () => {
      try {
        await API.patch(`/messages/${chatUserId}/read`);
        window.dispatchEvent(
          new CustomEvent("conversation-read", { detail: { userId: chatUserId } })
        );
      } catch (err) {
        console.warn("Could not mark messages read:", err?.message || err);
      }
    };

    const fetchConversation = async (showLoader = true) => {
      if (showLoader) setLoading(true);
      setError("");

      try {
        const response = await API.get(`/messages/${chatUserId}`);
        if (isMounted) {
          setMessages(response.data?.messages || []);
          setTimeout(() => scrollToBottom("auto"), 40);
        }
      } catch (err) {
        if (isMounted) {
          console.error("Failed to fetch conversation:", err);
          setError(
            err.response?.data?.message ||
              "Unable to load conversation. Please try again."
          );
        }
      } finally {
        if (isMounted && showLoader) {
          setLoading(false);
        }
      }
    };

    markAsRead();
    fetchConversation(true);

    const handleWsReconnected = () => {
      fetchConversation(false);
      markAsRead();
    };

    window.addEventListener("ws-reconnected", handleWsReconnected);

    return () => {
      isMounted = false;
      window.removeEventListener("ws-reconnected", handleWsReconnected);
    };
  }, [chatUserId]);

  // Real-time incoming messages, read receipts, and typing indicators
  useEffect(() => {
    if (!chatUserId) return;

    const handleIncomingMessage = (event) => {
      const incoming = event.detail;
      if (!incoming) return;

      const senderId = getUserId(incoming.sender);
      const receiverId = getUserId(incoming.receiver);

      const belongsToConversation =
        (senderId === chatUserId && receiverId === currentUserId) ||
        (senderId === currentUserId && receiverId === chatUserId);

      if (!belongsToConversation) return;

      setPartnerTyping(false);

      setMessages((prev) => {
        if (incoming._id && prev.some((m) => m._id === incoming._id)) {
          return prev;
        }
        // Reconcile optimistic pending message from current user if matching content
        if (senderId === currentUserId) {
          const pendingIdx = prev.findIndex(
            (m) => m._pending && m.content === incoming.content
          );
          if (pendingIdx !== -1) {
            const next = [...prev];
            next[pendingIdx] = incoming;
            return next;
          }
        }
        return [...prev, incoming];
      });

      if (senderId === chatUserId) {
        API.patch(`/messages/${chatUserId}/read`)
          .then(() => {
            window.dispatchEvent(
              new CustomEvent("conversation-read", { detail: { userId: chatUserId } })
            );
          })
          .catch(() => {});
      }
    };

    const handleMessagesRead = (event) => {
      const readerId = getUserId(event.detail?.readerId);
      if (!readerId || readerId !== chatUserId) return;

      setMessages((prev) =>
        prev.map((m) => {
          const senderId = getUserId(m.sender);
          if (senderId === currentUserId && !m.isRead) {
            return { ...m, isRead: true };
          }
          return m;
        })
      );
    };

    const handleTypingEvent = (event) => {
      const { senderId, active } = event.detail || {};
      if (getUserId(senderId) !== chatUserId) return;

      setPartnerTyping(Boolean(active));
      if (partnerTypingClearRef.current) {
        clearTimeout(partnerTypingClearRef.current);
      }
      if (active) {
        partnerTypingClearRef.current = setTimeout(() => {
          setPartnerTyping(false);
        }, 3200);
      }
    };

    window.addEventListener("ws-message-new", handleIncomingMessage);
    window.addEventListener("ws-messages-read", handleMessagesRead);
    window.addEventListener("ws-typing", handleTypingEvent);

    return () => {
      window.removeEventListener("ws-message-new", handleIncomingMessage);
      window.removeEventListener("ws-messages-read", handleMessagesRead);
      window.removeEventListener("ws-typing", handleTypingEvent);
      if (partnerTypingClearRef.current) {
        clearTimeout(partnerTypingClearRef.current);
      }
    };
  }, [chatUserId, currentUserId]);

  useEffect(() => {
    return () => {
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    };
  }, []);

  // Scroll to bottom when messages list changes
  useEffect(() => {
    scrollToBottom("smooth");
  }, [messages.length, partnerTyping]);

  const emitTypingSignal = (active) => {
    if (!chatUserId) return;
    window.dispatchEvent(
      new CustomEvent("ws-send", {
        detail: {
          type: active ? "typing:start" : "typing:stop",
          receiverId: chatUserId,
        },
      })
    );
  };

  const handleSendMessage = async (e) => {
    if (e) e.preventDefault();

    const trimmed = inputText.trim();
    if (!trimmed || !chatUserId) return;

    const tempId = `temp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const optimisticMessage = {
      _id: tempId,
      _pending: true,
      sender: currentUser,
      receiver: chatUser,
      content: trimmed,
      isRead: false,
      createdAt: new Date().toISOString(),
    };

    setError("");
    setInputText("");
    emitTypingSignal(false);
    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }

    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.focus();
    }

    setMessages((prev) => [...prev, optimisticMessage]);
    setTimeout(() => scrollToBottom("smooth"), 30);

    try {
      const response = await API.post("/messages", {
        receiver: chatUserId,
        content: trimmed,
      });

      const realMsg = response.data?.data || response.data?.messageDoc;
      if (realMsg) {
        setMessages((prev) => {
          const alreadyExists = prev.some(
            (m) => m._id === realMsg._id && m._id !== tempId
          );
          if (alreadyExists) {
            return prev.filter((m) => m._id !== tempId);
          }
          const hasTemp = prev.some((m) => m._id === tempId);
          if (hasTemp) {
            return prev.map((m) => (m._id === tempId ? realMsg : m));
          }
          return [...prev, realMsg];
        });
      } else {
        setMessages((prev) =>
          prev.map((m) => (m._id === tempId ? { ...m, _pending: false } : m))
        );
      }
    } catch (err) {
      console.error("Failed to send message:", err);
      setMessages((prev) =>
        prev.map((m) =>
          m._id === tempId ? { ...m, _pending: false, _failed: true } : m
        )
      );
      setError(
        err.response?.data?.message ||
          "Could not send message. Please check your connection."
      );
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const handleTextChange = (e) => {
    const val = e.target.value;
    setInputText(val);

    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${Math.min(
        textareaRef.current.scrollHeight,
        120
      )}px`;
    }

    const now = Date.now();
    if (val.trim()) {
      if (now - lastTypingEmitRef.current > 1800) {
        emitTypingSignal(true);
        lastTypingEmitRef.current = now;
      }
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      typingTimerRef.current = setTimeout(() => {
        emitTypingSignal(false);
        lastTypingEmitRef.current = 0;
      }, 2400);
    } else {
      emitTypingSignal(false);
    }
  };

  const isSentByMe = (msg) => {
    const senderId = getUserId(msg?.sender);
    if (currentUserId && senderId) {
      return senderId === currentUserId;
    }
    const senderEmail = getUserEmail(msg?.sender);
    if (currentUserEmail && senderEmail) {
      return senderEmail === currentUserEmail;
    }
    if (chatUserId && senderId) {
      return senderId !== chatUserId;
    }
    if (chatUserEmail && senderEmail) {
      return senderEmail !== chatUserEmail;
    }
    return false;
  };

  if (!chatUser) {
    return (
      <section className="chat-page">
        <div className="chat-header">
          <button type="button" className="chat-back-button" onClick={onBack}>
            ← Back
          </button>
        </div>
        <div className="chat-empty-state">
          <p>No user selected for messaging.</p>
        </div>
      </section>
    );
  }

  const handleOpenProfile = () => {
    if (onProfileClick && chatUserId) {
      onProfileClick(chatUserId, chatUser);
    }
  };

  return (
    <section className="chat-page">
      {/* Header */}
      <header className="chat-header">
        <div className="chat-header-left">
          <button
            type="button"
            className="chat-back-button"
            onClick={onBack}
            aria-label="Back to Profile"
          >
            ← Back
          </button>

          <button
            type="button"
            className="chat-user-profile chat-user-profile-btn"
            onClick={handleOpenProfile}
            disabled={!onProfileClick || !chatUserId}
            title={chatUser.name ? `View ${chatUser.name}'s profile` : "View profile"}
            aria-label={chatUser.name ? `View ${chatUser.name}'s profile` : "View profile"}
          >
            <UserAvatar user={chatUser} className="chat-avatar" />

            <div className="chat-user-meta">
              <h2>{chatUser.name}</h2>
              <div className="chat-user-subtitle">
                {partnerTyping ? (
                  <span className="chat-typing-status">typing...</span>
                ) : (
                  <>
                    {chatUser.college && <span>{chatUser.college}</span>}
                    {chatUser.role && (
                      <span className="chat-user-badge">{chatUser.role}</span>
                    )}
                  </>
                )}
              </div>
            </div>
          </button>
        </div>
      </header>

      {/* Messages Feed */}
      <div className="chat-messages-container">
        {error && (
          <div className="chat-error-banner">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError("")}
              aria-label="Dismiss error"
            >
              ×
            </button>
          </div>
        )}

        {loading ? (
          <div className="chat-loading-state">
            <div className="chat-spinner" />
            <p>Loading conversation...</p>
          </div>
        ) : messages.length === 0 ? (
          <div className="chat-empty-state">
            <div className="chat-empty-icon">💬</div>
            <h3>No messages yet. Start the conversation.</h3>
            <p>
              Say hello to {chatUser.name} to connect and collaborate on campus
              projects.
            </p>
          </div>
        ) : (
          messages.map((msg, index) => {
            const sent = isSentByMe(msg);
            const prevMsg = index > 0 ? messages[index - 1] : null;
            const prevSent = prevMsg ? isSentByMe(prevMsg) : null;
            const currentDayKey = getDateKey(msg.createdAt);
            const prevDayKey = prevMsg ? getDateKey(prevMsg.createdAt) : "";
            const showDateDivider = currentDayKey && currentDayKey !== prevDayKey;

            const timeGapMs =
              prevMsg?.createdAt && msg.createdAt
                ? new Date(msg.createdAt) - new Date(prevMsg.createdAt)
                : Infinity;
            const isFirstInGroup =
              !prevMsg ||
              showDateDivider ||
              prevSent !== sent ||
              timeGapMs > 3 * 60 * 1000;

            const key = msg._id || index;
            const time = formatMessageTime(msg.createdAt);

            return (
              <React.Fragment key={key}>
                {showDateDivider && (
                  <div className="chat-date-divider">
                    <span>{formatDateDivider(msg.createdAt)}</span>
                  </div>
                )}

                <div
                  className={`chat-message-row ${sent ? "sent" : "received"} ${
                    isFirstInGroup ? "group-start" : "group-cont"
                  }`}
                >
                  {!sent && (
                    <div className="chat-row-avatar-slot">
                      {isFirstInGroup && (
                        <button
                          type="button"
                          className="chat-inline-avatar-btn"
                          onClick={handleOpenProfile}
                          title={chatUser.name}
                          aria-label={`View ${chatUser.name}'s profile`}
                        >
                          <UserAvatar
                            user={msg.sender?.name ? msg.sender : chatUser}
                            className="chat-inline-avatar"
                            size={28}
                          />
                        </button>
                      )}
                    </div>
                  )}

                  <div
                    className={`chat-bubble ${isFirstInGroup ? "has-tail" : ""} ${
                      msg._failed ? "is-failed" : ""
                    }`}
                  >
                    <div className="chat-bubble-body">
                      {isFirstInGroup && (
                        <span
                          className={`chat-bubble-sender ${
                            sent ? "sent" : "received"
                          }`}
                        >
                          {sent ? "You" : msg.sender?.name || chatUser.name || "Peer"}
                        </span>
                      )}

                      <div className="chat-bubble-content-row">
                        <span className="chat-bubble-text">{msg.content}</span>

                        <span className="chat-bubble-meta">
                          {time && <span className="chat-timestamp">{time}</span>}
                          {sent && (
                            <span
                              className={`chat-tick ${
                                msg._failed
                                  ? "failed"
                                  : msg._pending
                                  ? "pending"
                                  : msg.isRead
                                  ? "read"
                                  : "delivered"
                              }`}
                              title={
                                msg._failed
                                  ? "Failed to send"
                                  : msg._pending
                                  ? "Sending..."
                                  : msg.isRead
                                  ? "Read"
                                  : "Delivered"
                              }
                            >
                              {msg._failed
                                ? "!"
                                : msg._pending
                                ? "✓"
                                : "✓✓"}
                            </span>
                          )}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </React.Fragment>
            );
          })
        )}

        {partnerTyping && (
          <div className="chat-message-row received group-start">
            <div className="chat-row-avatar-slot">
              <UserAvatar user={chatUser} className="chat-inline-avatar" size={28} />
            </div>
            <div className="chat-bubble has-tail chat-typing-bubble" aria-label="Typing">
              <span className="typing-dots">
                <i />
                <i />
                <i />
              </span>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input Composer */}
      <div className="chat-composer-container">
        <form className="chat-form" onSubmit={handleSendMessage}>
          <div className="chat-textarea-wrapper">
            <textarea
              ref={textareaRef}
              rows={1}
              value={inputText}
              onChange={handleTextChange}
              onKeyDown={handleKeyDown}
              placeholder={`Message ${chatUser.name || "peer"}...`}
              className="chat-input"
            />
          </div>

          <button
            type="submit"
            className="chat-send-button"
            disabled={!inputText.trim()}
            aria-label="Send message"
          >
            <span>Send</span>
            <svg viewBox="0 0 24 24">
              <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" />
            </svg>
          </button>
        </form>
      </div>
    </section>
  );
}

export default ChatPage;
