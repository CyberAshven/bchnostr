//! Bounded Marmot/NIP-EE chat state core for BCHNostr.
//!
//! Pure, deterministic chat logic with no external dependencies:
//! - message validation (hex identities, size caps, timestamp skew)
//! - deduplication by event id and author-scoped edits (kind 1009)
//! - reactions keyed by target message
//! - bounded history with oldest-message eviction
//! - thread lookup via parent event id
//! - kind 445 `h` tag cardinality validation used by Marmot transport
//!
//! The crate compiles as a normal library for native tests and as a cdylib
//! for optional WebAssembly embedding.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fmt;

pub const MAX_CONTENT_BYTES: usize = 64 * 1024;
pub const MAX_MESSAGES: usize = 512;
pub const MAX_REACTIONS_PER_TARGET: usize = 256;
pub const MAX_FUTURE_SKEW_SECS: u64 = 300;
pub const MAX_MESSAGE_AGE_SECS: u64 = 90 * 24 * 60 * 60;
pub const KIND_CHAT: u32 = 9;
pub const KIND_EDIT: u32 = 1009;
pub const KIND_REACTION: u32 = 7;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChatError {
    InvalidHex(String),
    ContentTooLarge(usize),
    EmptyContent,
    InvalidKind(u32),
    FutureTimestamp(u64),
    TooOld(u64),
    InvalidGroupId,
    DuplicateMember(String),
    InvalidParentId,
    NotFound(String),
    EditNotAllowed,
    StaleEdit,
    ReactionLimit,
    InvalidTags(&'static str),
}

impl fmt::Display for ChatError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidHex(field) => write!(f, "invalid 32-byte hex for {field}"),
            Self::ContentTooLarge(len) => write!(f, "content too large: {len} bytes"),
            Self::EmptyContent => write!(f, "content is empty"),
            Self::InvalidKind(kind) => write!(f, "unsupported kind {kind}"),
            Self::FutureTimestamp(ts) => write!(f, "timestamp {ts} is too far in the future"),
            Self::TooOld(ts) => write!(f, "timestamp {ts} is too old"),
            Self::InvalidGroupId => write!(f, "group id must be 64 lowercase hex characters"),
            Self::DuplicateMember(pk) => write!(f, "member already present: {pk}"),
            Self::InvalidParentId => write!(f, "parent event id is invalid"),
            Self::NotFound(id) => write!(f, "event not found: {id}"),
            Self::EditNotAllowed => write!(f, "only the original author can edit a message"),
            Self::StaleEdit => write!(f, "edit is older than the message or previous edit"),
            Self::ReactionLimit => write!(f, "reaction limit reached for this message"),
            Self::InvalidTags(reason) => write!(f, "invalid tags: {reason}"),
        }
    }
}

impl std::error::Error for ChatError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatMessage {
    pub id: String,
    pub group_id: String,
    pub author: String,
    pub content: String,
    pub created_at: u64,
    pub kind: u32,
    pub reply_to: Option<String>,
    pub edited_at: Option<u64>,
    pub deleted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reaction {
    pub id: String,
    pub target_id: String,
    pub author: String,
    pub emoji: String,
    pub created_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InsertOutcome {
    Inserted,
    Updated,
    Duplicate,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct ChatStats {
    pub messages: usize,
    pub active_messages: usize,
    pub edits: usize,
    pub reactions: usize,
    pub evicted: usize,
}

#[derive(Debug)]
pub struct ChatState {
    group_id: String,
    members: Vec<String>,
    messages: Vec<ChatMessage>,
    index: HashMap<String, usize>,
    seen_edit_ids: HashSet<String>,
    seen_edit_order: VecDeque<String>,
    reactions: Vec<Reaction>,
    reaction_ids: HashSet<String>,
    reactions_by_target: HashMap<String, usize>,
    evicted: usize,
}

/// Validate exactly 32 lowercase hex bytes (64 characters).
pub fn is_hex_32(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn normalize_hex_32(value: &str) -> Option<String> {
    let lowered = value.trim().to_ascii_lowercase();
    if is_hex_32(&lowered) {
        Some(lowered)
    } else {
        None
    }
}

/// Validate a message before inserting it. Returns the normalized message.
pub fn validate_message(
    id: &str,
    group_id: &str,
    author: &str,
    content: &str,
    created_at: u64,
    kind: u32,
    reply_to: Option<&str>,
    now: u64,
) -> Result<ChatMessage, ChatError> {
    let id = normalize_hex_32(id).ok_or_else(|| ChatError::InvalidHex("event id".into()))?;
    let group_id = normalize_hex_32(group_id).ok_or(ChatError::InvalidGroupId)?;
    let author = normalize_hex_32(author).ok_or_else(|| ChatError::InvalidHex("author".into()))?;
    if kind != KIND_CHAT && kind != KIND_EDIT {
        return Err(ChatError::InvalidKind(kind));
    }
    if content.trim().is_empty() {
        return Err(ChatError::EmptyContent);
    }
    if content.len() > MAX_CONTENT_BYTES {
        return Err(ChatError::ContentTooLarge(content.len()));
    }
    if content.contains('\0') {
        return Err(ChatError::EmptyContent);
    }
    if created_at > now.saturating_add(MAX_FUTURE_SKEW_SECS) {
        return Err(ChatError::FutureTimestamp(created_at));
    }
    if created_at.saturating_add(MAX_MESSAGE_AGE_SECS) < now {
        return Err(ChatError::TooOld(created_at));
    }
    let reply_to = match reply_to {
        Some(parent) => Some(
            normalize_hex_32(parent).ok_or(ChatError::InvalidParentId)?,
        ),
        None => None,
    };
    Ok(ChatMessage {
        id,
        group_id,
        author,
        content: content.to_string(),
        created_at,
        kind,
        reply_to,
        edited_at: None,
        deleted: false,
    })
}

/// Validate kind 445 tags: exactly one `["h", <64-hex>]` and at most one
/// `["expiration", <digits>]`; no other tags are permitted by Marmot.
pub fn validate_group_event_tags(tags: &[Vec<String>]) -> Result<String, ChatError> {
    let mut h: Option<String> = None;
    let mut expiration_seen = false;
    for tag in tags {
        if tag.is_empty() {
            return Err(ChatError::InvalidTags("empty tag"));
        }
        match tag[0].as_str() {
            "h" => {
                if h.is_some() {
                    return Err(ChatError::InvalidTags("duplicate h tag"));
                }
                if tag.len() != 2 {
                    return Err(ChatError::InvalidTags("h tag must have one value"));
                }
                let value = normalize_hex_32(&tag[1])
                    .ok_or(ChatError::InvalidTags("h tag must be 64 lowercase hex"))?;
                h = Some(value);
            }
            "expiration" => {
                if expiration_seen {
                    return Err(ChatError::InvalidTags("duplicate expiration tag"));
                }
                if tag.len() != 2 || tag[1].is_empty() || !tag[1].bytes().all(|b| b.is_ascii_digit()) {
                    return Err(ChatError::InvalidTags("invalid expiration tag"));
                }
                expiration_seen = true;
            }
            _ => return Err(ChatError::InvalidTags("tag not permitted on kind 445")),
        }
    }
    h.ok_or(ChatError::InvalidTags("missing h tag"))
}

/// Validate a kind 30443 `d` slot value.
pub fn validate_key_package_slot(slot: &str) -> Result<String, ChatError> {
    normalize_hex_32(slot).ok_or_else(|| ChatError::InvalidHex("key package d slot".into()))
}

/// Reaction emoji validation: 1 to 64 UTF-8 bytes, no control characters.
pub fn validate_emoji(emoji: &str) -> Result<(), ChatError> {
    if emoji.is_empty() || emoji.len() > 64 || emoji.chars().any(|c| c.is_control()) {
        return Err(ChatError::EmptyContent);
    }
    Ok(())
}

impl ChatState {
    pub fn new(group_id: &str) -> Result<Self, ChatError> {
        let group_id = normalize_hex_32(group_id).ok_or(ChatError::InvalidGroupId)?;
        Ok(Self {
            group_id,
            members: Vec::new(),
            messages: Vec::new(),
            index: HashMap::new(),
            seen_edit_ids: HashSet::new(),
            seen_edit_order: VecDeque::new(),
            reactions: Vec::new(),
            reaction_ids: HashSet::new(),
            reactions_by_target: HashMap::new(),
            evicted: 0,
        })
    }

    pub fn group_id(&self) -> &str {
        &self.group_id
    }

    pub fn add_member(&mut self, pubkey: &str) -> Result<(), ChatError> {
        let pk = normalize_hex_32(pubkey).ok_or_else(|| ChatError::InvalidHex("member".into()))?;
        if self.members.contains(&pk) {
            return Err(ChatError::DuplicateMember(pk));
        }
        self.members.push(pk);
        Ok(())
    }

    pub fn members(&self) -> &[String] {
        &self.members
    }

    pub fn insert_message(&mut self, message: ChatMessage, now: u64) -> Result<InsertOutcome, ChatError> {
        let validated = validate_message(
            &message.id,
            &message.group_id,
            &message.author,
            &message.content,
            message.created_at,
            message.kind,
            message.reply_to.as_deref(),
            now,
        )?;
        if validated.group_id != self.group_id {
            return Err(ChatError::InvalidGroupId);
        }
        if self.index.contains_key(&validated.id) || self.seen_edit_ids.contains(&validated.id) {
            return Ok(InsertOutcome::Duplicate);
        }
        if validated.kind == KIND_EDIT {
            let parent = validated.reply_to.as_deref().ok_or(ChatError::InvalidParentId)?;
            let Some(&parent_idx) = self.index.get(parent) else {
                return Err(ChatError::NotFound(parent.to_string()));
            };
            let parent_msg = &mut self.messages[parent_idx];
            if parent_msg.author != validated.author {
                return Err(ChatError::EditNotAllowed);
            }
            if parent_msg.deleted {
                return Err(ChatError::NotFound(parent.to_string()));
            }
            if validated.created_at <= parent_msg.created_at
                || parent_msg.edited_at.is_some_and(|prev| validated.created_at <= prev)
            {
                return Err(ChatError::StaleEdit);
            }
            parent_msg.content = validated.content.clone();
            parent_msg.edited_at = Some(validated.created_at);
            self.record_edit_id(validated.id.clone());
            return Ok(InsertOutcome::Updated);
        }

        // Reject replying to an unknown or deleted parent, but allow a reply
        // to arrive just before the parent? No: deterministic state rejects it
        // and the caller can retry later.
        if let Some(parent) = &validated.reply_to {
            let Some(&parent_idx) = self.index.get(parent) else {
                return Err(ChatError::NotFound(parent.clone()));
            };
            if self.messages[parent_idx].deleted {
                return Err(ChatError::NotFound(parent.clone()));
            }
        }

        self.index.insert(validated.id.clone(), self.messages.len());
        self.messages.push(validated);
        while self.messages.len() > MAX_MESSAGES {
            // Evict the oldest message by timestamp, not insertion order.
            let oldest = self
                .messages
                .iter()
                .enumerate()
                .min_by(|(_, a), (_, b)| {
                    a.created_at
                        .cmp(&b.created_at)
                        .then_with(|| a.id.cmp(&b.id))
                })
                .map(|(i, _)| i)
                .unwrap_or(0);
            let removed = self.messages.remove(oldest);
            self.index.clear();
            for (i, msg) in self.messages.iter().enumerate() {
                self.index.insert(msg.id.clone(), i);
            }
            self.prune_reactions_for(&removed.id);
            self.evicted += 1;
        }
        Ok(InsertOutcome::Inserted)
    }

    fn record_edit_id(&mut self, id: String) {
        self.seen_edit_ids.insert(id.clone());
        self.seen_edit_order.push_back(id);
        while self.seen_edit_order.len() > MAX_MESSAGES {
            if let Some(oldest) = self.seen_edit_order.pop_front() {
                self.seen_edit_ids.remove(&oldest);
            }
        }
    }

    fn prune_reactions_for(&mut self, target_id: &str) {
        let mut removed_ids = Vec::new();
        self.reactions.retain(|reaction| {
            if reaction.target_id == target_id {
                removed_ids.push(reaction.id.clone());
                false
            } else {
                true
            }
        });
        for id in removed_ids {
            self.reaction_ids.remove(&id);
        }
        self.reactions_by_target.remove(target_id);
    }

    pub fn delete_message(&mut self, id: &str) -> Result<(), ChatError> {
        let id = normalize_hex_32(id).ok_or_else(|| ChatError::InvalidHex("event id".into()))?;
        let Some(&idx) = self.index.get(&id) else {
            return Err(ChatError::NotFound(id));
        };
        self.messages[idx].deleted = true;
        self.messages[idx].content.clear();
        self.prune_reactions_for(&id);
        Ok(())
    }

    pub fn insert_reaction(
        &mut self,
        id: &str,
        target_id: &str,
        author: &str,
        emoji: &str,
        created_at: u64,
        now: u64,
    ) -> Result<bool, ChatError> {
        let id = normalize_hex_32(id).ok_or_else(|| ChatError::InvalidHex("reaction id".into()))?;
        let target = normalize_hex_32(target_id)
            .ok_or_else(|| ChatError::InvalidHex("target id".into()))?;
        let author = normalize_hex_32(author).ok_or_else(|| ChatError::InvalidHex("author".into()))?;
        validate_emoji(emoji)?;
        if created_at > now.saturating_add(MAX_FUTURE_SKEW_SECS) {
            return Err(ChatError::FutureTimestamp(created_at));
        }
        if self.reaction_ids.contains(&id) {
            return Ok(false);
        }
        let Some(&target_idx) = self.index.get(&target) else {
            return Err(ChatError::NotFound(target));
        };
        if self.messages[target_idx].deleted {
            return Err(ChatError::NotFound(target));
        }
        let count = self.reactions_by_target.entry(target.clone()).or_insert(0);
        if *count >= MAX_REACTIONS_PER_TARGET {
            return Err(ChatError::ReactionLimit);
        }
        *count += 1;
        self.reaction_ids.insert(id.clone());
        self.reactions.push(Reaction {
            id,
            target_id: target,
            author,
            emoji: emoji.to_string(),
            created_at,
        });
        Ok(true)
    }

    pub fn messages(&self) -> &[ChatMessage] {
        &self.messages
    }

    pub fn active_messages(&self) -> Vec<&ChatMessage> {
        self.messages.iter().filter(|m| !m.deleted).collect()
    }

    pub fn get_message(&self, id: &str) -> Option<&ChatMessage> {
        let id = normalize_hex_32(id)?;
        self.index.get(&id).and_then(|&i| self.messages.get(i))
    }

    pub fn thread_replies(&self, parent_id: &str) -> Vec<&ChatMessage> {
        let Some(parent) = normalize_hex_32(parent_id) else {
            return Vec::new();
        };
        let mut replies: Vec<&ChatMessage> = self
            .messages
            .iter()
            .filter(|m| !m.deleted && m.reply_to.as_deref() == Some(parent.as_str()))
            .collect();
        replies.sort_by(|a, b| a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id)));
        replies
    }

    pub fn reaction_summary(&self, target_id: &str) -> BTreeMap<String, usize> {
        let Some(target) = normalize_hex_32(target_id) else {
            return BTreeMap::new();
        };
        let mut counts = BTreeMap::new();
        for reaction in self.reactions.iter().filter(|r| r.target_id == target) {
            *counts.entry(reaction.emoji.clone()).or_insert(0) += 1;
        }
        counts
    }

    pub fn reaction_count_for_target(&self, target_id: &str) -> usize {
        normalize_hex_32(target_id)
            .and_then(|t| self.reactions_by_target.get(&t).copied())
            .unwrap_or(0)
    }

    pub fn stats(&self) -> ChatStats {
        ChatStats {
            messages: self.messages.len(),
            active_messages: self.messages.iter().filter(|m| !m.deleted).count(),
            edits: self.messages.iter().filter(|m| m.edited_at.is_some()).count(),
            reactions: self.reactions.len(),
            evicted: self.evicted,
        }
    }
}

// Simple stable exports for WASM hosts and tests.
#[no_mangle]
pub extern "C" fn chat_core_max_content_bytes() -> usize {
    MAX_CONTENT_BYTES
}

#[no_mangle]
pub extern "C" fn chat_core_max_messages() -> usize {
    MAX_MESSAGES
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(ch: char) -> String {
        ch.to_string().repeat(64)
    }

    fn msg(id: char, author: char, content: &str, ts: u64) -> ChatMessage {
        validate_message(&hex(id), &hex('0'), &hex(author), content, ts, KIND_CHAT, None, ts)
            .expect("valid message")
    }

    #[test]
    fn validates_hex_and_content_boundaries() {
        assert!(is_hex_32(&hex('a')));
        assert!(!is_hex_32(&hex('A')));
        assert!(normalize_hex_32(&hex('A')).is_some());
        assert!(normalize_hex_32("abc").is_none());
        let exactly = "x".repeat(MAX_CONTENT_BYTES);
        assert!(validate_message(&hex('1'), &hex('0'), &hex('a'), &exactly, 1_000, KIND_CHAT, None, 1_000).is_ok());
        let too_long = "x".repeat(MAX_CONTENT_BYTES + 1);
        assert_eq!(
            validate_message(&hex('1'), &hex('0'), &hex('a'), &too_long, 1_000, KIND_CHAT, None, 1_000),
            Err(ChatError::ContentTooLarge(MAX_CONTENT_BYTES + 1))
        );
        assert_eq!(
            validate_message(&hex('1'), &hex('0'), &hex('a'), "   ", 1_000, KIND_CHAT, None, 1_000),
            Err(ChatError::EmptyContent)
        );
        assert!(matches!(
            validate_message(&hex('1'), &hex('0'), &hex('a'), "ok", 1_301, KIND_CHAT, None, 1_000),
            Err(ChatError::FutureTimestamp(_))
        ));
        assert!(validate_message(&hex('1'), &hex('0'), &hex('a'), "ok", 1_300, KIND_CHAT, None, 1_000).is_ok());
        assert!(matches!(
            validate_message(&hex('1'), &hex('0'), &hex('a'), "ok", 1, KIND_CHAT, None, MAX_MESSAGE_AGE_SECS + 2),
            Err(ChatError::TooOld(_))
        ));
    }

    #[test]
    fn inserts_dedupes_edits_and_deletes() {
        let mut state = ChatState::new(&hex('0')).unwrap();
        assert_eq!(state.insert_message(msg('1', 'a', "hello", 10), 20).unwrap(), InsertOutcome::Inserted);
        assert_eq!(state.insert_message(msg('1', 'a', "hello", 10), 20).unwrap(), InsertOutcome::Duplicate);

        let edit = validate_message(
            &hex('2'), &hex('0'), &hex('a'), "edited", 15, KIND_EDIT, Some(&hex('1')), 20,
        ).unwrap();
        assert_eq!(state.insert_message(edit, 20).unwrap(), InsertOutcome::Updated);
        assert_eq!(state.get_message(&hex('1')).unwrap().content, "edited");
        assert_eq!(state.get_message(&hex('1')).unwrap().edited_at, Some(15));

        let bad_edit = validate_message(
            &hex('3'), &hex('0'), &hex('b'), "hijack", 16, KIND_EDIT, Some(&hex('1')), 20,
        ).unwrap();
        assert_eq!(state.insert_message(bad_edit, 20), Err(ChatError::EditNotAllowed));

        // Duplicate edit ids are ignored and older edits cannot overwrite newer content.
        state.insert_reaction(&hex('4'), &hex('1'), &hex('b'), "🔥", 16, 20).unwrap();
        let stale_edit = validate_message(
            &hex('5'), &hex('0'), &hex('a'), "older", 12, KIND_EDIT, Some(&hex('1')), 20,
        ).unwrap();
        assert_eq!(state.insert_message(stale_edit, 20), Err(ChatError::StaleEdit));
        assert_eq!(state.get_message(&hex('1')).unwrap().content, "edited");
        state.delete_message(&hex('1')).unwrap();
        assert!(state.get_message(&hex('1')).unwrap().deleted);
        assert_eq!(state.reaction_count_for_target(&hex('1')), 0);
        assert!(state.reaction_summary(&hex('1')).is_empty());
        assert_eq!(state.active_messages().len(), 0);
    }

    #[test]
    fn edit_ids_are_deduplicated() {
        let mut state = ChatState::new(&hex('0')).unwrap();
        state.insert_message(msg('1', 'a', "hello", 10), 20).unwrap();
        let edit = validate_message(
            &hex('2'), &hex('0'), &hex('a'), "edited", 15, KIND_EDIT, Some(&hex('1')), 20,
        ).unwrap();
        assert_eq!(state.insert_message(edit.clone(), 20).unwrap(), InsertOutcome::Updated);
        assert_eq!(state.insert_message(edit, 20).unwrap(), InsertOutcome::Duplicate);
    }

    #[test]
    fn replies_require_an_existing_parent_and_thread_view_orders_by_time() {
        let mut state = ChatState::new(&hex('0')).unwrap();
        let orphan = validate_message(
            &hex('1'), &hex('0'), &hex('a'), "reply", 10, KIND_CHAT, Some(&hex('9')), 20,
        ).unwrap();
        assert!(matches!(state.insert_message(orphan, 20), Err(ChatError::NotFound(_))));
        state.insert_message(msg('9', 'a', "root", 5), 20).unwrap();
        let reply = validate_message(
            &hex('1'), &hex('0'), &hex('b'), "first", 10, KIND_CHAT, Some(&hex('9')), 20,
        ).unwrap();
        let reply2 = validate_message(
            &hex('2'), &hex('0'), &hex('c'), "second", 11, KIND_CHAT, Some(&hex('9')), 20,
        ).unwrap();
        state.insert_message(reply2, 20).unwrap();
        state.insert_message(reply, 20).unwrap();
        let thread: Vec<_> = state.thread_replies(&hex('9')).iter().map(|m| m.content.as_str()).collect();
        assert_eq!(thread, vec!["first", "second"]);
    }

    #[test]
    fn reactions_are_deduped_and_bounded() {
        let mut state = ChatState::new(&hex('0')).unwrap();
        state.insert_message(msg('1', 'a', "hi", 10), 20).unwrap();
        assert!(state.insert_reaction(&hex('2'), &hex('1'), &hex('b'), "🔥", 12, 20).unwrap());
        assert!(!state.insert_reaction(&hex('2'), &hex('1'), &hex('b'), "🔥", 12, 20).unwrap());
        assert!(state.insert_reaction(&hex('3'), &hex('1'), &hex('c'), "💚", 13, 20).unwrap());
        assert_eq!(state.reaction_summary(&hex('1')).get("🔥"), Some(&1));
        assert_eq!(state.reaction_count_for_target(&hex('1')), 2);
        assert!(state.insert_reaction(&hex('4'), &hex('1'), &hex('d'), "\n", 14, 20).is_err());
    }

    #[test]
    fn evicts_oldest_messages_at_the_cap() {
        let mut state = ChatState::new(&hex('0')).unwrap();
        for i in 0..MAX_MESSAGES - 1 {
            let id = format!("{:064x}", i + 1);
            let author = format!("{:064x}", 0x1000 + i);
            let message = validate_message(&id, &hex('0'), &author, "m", 1_000 + i as u64, KIND_CHAT, None, 10_000).unwrap();
            assert_eq!(state.insert_message(message, 10_000).unwrap(), InsertOutcome::Inserted);
        }
        // Insert an older message last: eviction must still remove it first.
        let late_id = format!("{:064x}", 0x3000);
        let late_author = format!("{:064x}", 0x3001);
        let late = validate_message(&late_id, &hex('0'), &late_author, "late", 5, KIND_CHAT, None, 10_000).unwrap();
        state.insert_message(late, 10_000).unwrap();
        state.insert_reaction(&hex('9'), &late_id, &late_author, "🔥", 6, 10_000).unwrap();
        assert_eq!(state.messages().len(), MAX_MESSAGES);
        let extra_id = format!("{:064x}", MAX_MESSAGES + 1);
        let extra_author = format!("{:064x}", 0x2000);
        let extra = validate_message(&extra_id, &hex('0'), &extra_author, "last", 2_000, KIND_CHAT, None, 10_000).unwrap();
        state.insert_message(extra, 10_000).unwrap();
        assert_eq!(state.stats().evicted, 1);
        assert_eq!(state.messages().len(), MAX_MESSAGES);
        assert!(state.get_message(&late_id).is_none());
        assert_eq!(state.reaction_count_for_target(&late_id), 0);
        assert!(state.get_message(&format!("{:064x}", 1)).is_some());
        assert!(state.get_message(&format!("{:064x}", MAX_MESSAGES + 1)).is_some());
    }

    #[test]
    fn validates_kind_445_tags_and_slots() {
        let ok = vec![
            vec!["h".to_string(), hex('a')],
            vec!["expiration".to_string(), "1700000000".to_string()],
        ];
        assert_eq!(validate_group_event_tags(&ok).unwrap(), hex('a'));
        assert!(validate_group_event_tags(&[vec!["h".to_string(), hex('A')]]).is_ok());
        assert!(validate_group_event_tags(&[]).is_err());
        assert!(validate_group_event_tags(&[
            vec!["h".to_string(), hex('a')],
            vec!["h".to_string(), hex('b')],
        ]).is_err());
        assert!(validate_group_event_tags(&[vec!["h".to_string(), hex('a')], vec!["p".to_string(), hex('b')]]).is_err());
        assert!(validate_group_event_tags(&[vec!["h".to_string(), hex('a'), "extra".to_string()]]).is_err());
        assert!(validate_key_package_slot(&hex('c')).is_ok());
        assert!(validate_key_package_slot("not-hex").is_err());
    }

    #[test]
    fn members_are_unique_normalized_hex() {
        let mut state = ChatState::new(&hex('0')).unwrap();
        state.add_member(&hex('A')).unwrap();
        assert!(state.add_member(&hex('a')).is_err());
        assert_eq!(state.members(), &[hex('a')]);
    }
}
