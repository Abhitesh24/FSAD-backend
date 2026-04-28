const express = require('express');
const cors = require('cors');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
require('dotenv').config();

// Import the single database pool
const pool = require('./db');

const app = express();
const PORT = process.env.PORT || 3001;

// Middleware
app.use(cors());
app.use(express.json());

// --- Helpers ---
const normalizeType = (str) => {
  if (!str) return null;
  const lower = str.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
};

const sanitize = (str) => {
  if (str == null) return null;
  return String(str).replace(/[<>]/g, "");
};

// --- Auth Middleware ---
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  
  if (!token) return res.status(401).json({ error: 'Authentication token required.' });

  jwt.verify(token, process.env.JWT_SECRET || 'fallback_secret', (err, user) => {
    if (err) return res.status(403).json({ error: 'Invalid or expired token.' });
    req.user = user;
    next();
  });
}

function requireAdmin(req, res, next) {
  if (req.user.type !== 'Admin') return res.status(403).json({ error: 'Admin access required.' });
  next();
}

async function logAudit(userId, action, targetId) {
  try {
    await pool.query('INSERT INTO audit_logs (user_id, action, target_id) VALUES (?, ?, ?)', [userId, action, targetId]);
  } catch (err) {
    console.error("Audit log failed:", err.message);
  }
}

// --- General Routes ---
app.get("/api/test", (req, res) => {
  res.json({ message: "Backend working" });
});

// --- Authentication Routes ---
app.post('/api/auth/register', async (req, res) => {
  try {
    let { email, password, name, type } = req.body;

    if (!email || !password || !type) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    type = normalizeType(type);

    if (type === 'Admin') {
      return res.status(403).json({ error: 'Cannot register as Admin via this endpoint' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const orgName = sanitize(name) || email.split('@')[0];

    const [result] = await pool.query(
      'INSERT INTO organizations (name, email, password, type, status) VALUES (?, ?, ?, ?, ?)',
      [orgName, email.toLowerCase(), hashedPassword, type, 'Approved']
    );

    const [rows] = await pool.query('SELECT id, name, email, type, status FROM organizations WHERE id = ?', [result.insertId]);
    const user = rows[0];

    const token = jwt.sign({ id: user.id, type: user.type }, process.env.JWT_SECRET || 'fallback_secret', { expiresIn: '1d' });
    res.status(201).json({ token, user });

  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ error: 'Email already exists' });
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    let { email, password, type } = req.body;

    if (!email || !password || !type) {
      return res.status(400).json({ error: 'Missing credentials' });
    }

    type = normalizeType(type);

    const [rows] = await pool.query('SELECT * FROM organizations WHERE email = ?', [email.toLowerCase()]);
    if (rows.length === 0) return res.status(401).json({ error: 'Invalid Email or Password' });

    const user = rows[0];
    const match = await bcrypt.compare(password, user.password);
    
    if (!match) return res.status(401).json({ error: 'Invalid Email or Password' });
    if (user.type !== type) return res.status(403).json({ error: 'Invalid Portal. This account is registered as a different role.' });
    if (user.status === 'Rejected') return res.status(403).json({ error: 'Account rejected by Admin.' });

    delete user.password;
    const token = jwt.sign({ id: user.id, type: user.type }, process.env.JWT_SECRET || 'fallback_secret', { expiresIn: '1d' });
    res.json({ token, user });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- Listings Routes ---
app.get('/api/listings', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 1000;
    const offset = parseInt(req.query.offset) || 0;

    const [rows] = await pool.query(`
      SELECT l.*, o.name as donorName, c.name as claimedByName,
             (SELECT COUNT(*) FROM reports r WHERE r.listing_id = l.id AND r.status = 'Pending') as reports_count
      FROM listings l
      JOIN organizations o ON l.donor_id = o.id
      LEFT JOIN organizations c ON l.claimed_by_id = c.id
      ORDER BY l.created_at DESC
      LIMIT ? OFFSET ?
    `, [limit, offset]);

    const formatted = rows.map(r => ({
      id: r.id,
      title: r.title,
      expiry: r.expiry,
      status: r.status,
      distance: r.distance,
      quantity: r.quantity,
      time: r.time,
      location: r.location,
      donor_id: r.donor_id,
      donorName: r.donorName,
      contact: r.contact,
      isUrgent: !!r.is_urgent,
      claimed: !!r.claimed_by_id,
      claimedBy: r.claimedByName,
      claimed_by_id: r.claimed_by_id,
      pickedUp: !!r.picked_up,
      created_at: r.created_at,
      reports_count: r.reports_count || 0
    }));

    res.json(formatted);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/api/listings', authenticateToken, async (req, res) => {
  try {
    let { title, expiry, distance, quantity, time, location, contact, isUrgent } = req.body;

    title = sanitize(title);
    location = sanitize(location);
    contact = sanitize(contact);

    if (!title || !quantity || !location) {
      return res.status(400).json({ error: 'Title, quantity, and location are required.' });
    }

    const [result] = await pool.query(
      `INSERT INTO listings 
      (title, expiry, distance, quantity, time, location, donor_id, contact, is_urgent) 
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [title, expiry, distance, quantity, time, location, req.user.id, contact, isUrgent || false]
    );

    logAudit(req.user.id, 'CREATE_LISTING', result.insertId);
    res.status(201).json({ id: result.insertId, success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.put('/api/listings/:id', authenticateToken, async (req, res) => {
  try {
    const updates = req.body;
    const fields = [];
    const values = [];

    if (!req.params.id || isNaN(parseInt(req.params.id))) return res.status(400).json({ error: 'Invalid ID' });

    if (updates.title) { fields.push('title = ?'); values.push(sanitize(updates.title)); }
    if (updates.quantity) { fields.push('quantity = ?'); values.push(updates.quantity); }
    if (updates.time) { fields.push('time = ?'); values.push(sanitize(updates.time)); }
    if (updates.location) { fields.push('location = ?'); values.push(sanitize(updates.location)); }
    if (updates.status) { fields.push('status = ?'); values.push(updates.status); }
    if (updates.isUrgent !== undefined) { fields.push('is_urgent = ?'); values.push(updates.isUrgent); }
    if (updates.pickedUp !== undefined) { fields.push('picked_up = ?'); values.push(updates.pickedUp); }

    if (fields.length === 0) return res.json({ success: true });

    values.push(req.params.id);
    await pool.query(`UPDATE listings SET ${fields.join(', ')} WHERE id = ?`, values);

    logAudit(req.user.id, 'UPDATE_LISTING', req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.delete('/api/listings/:id', authenticateToken, async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT donor_id FROM listings WHERE id = ?', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Listing not found' });
    
    if (req.user.type !== 'Admin' && rows[0].donor_id !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized to delete this listing' });
    }

    const [result] = await pool.query('DELETE FROM listings WHERE id = ?', [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.patch('/api/listings/:id/claim', authenticateToken, async (req, res) => {
  try {
    if (req.user.type !== 'Recipient') return res.status(403).json({ error: 'Only recipients can claim' });
    if (!req.params.id || isNaN(parseInt(req.params.id))) return res.status(400).json({ error: 'Invalid ID' });

    const [result] = await pool.query(
      "UPDATE listings SET status = 'Claimed', claimed_by_id = ? WHERE id = ? AND status = 'Available' AND claimed_by_id IS NULL",
      [req.user.id, req.params.id]
    );

    if (result.affectedRows === 0) return res.status(400).json({ error: 'Listing not available or already claimed' });

    logAudit(req.user.id, 'CLAIM_LISTING', req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.patch('/api/listings/:id/unclaim', authenticateToken, async (req, res) => {
  try {
    if (req.user.type !== 'Recipient') return res.status(403).json({ error: 'Only recipients can unclaim' });

    const [rows] = await pool.query('SELECT status, claimed_by_id FROM listings WHERE id = ?', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    if (rows[0].claimed_by_id !== req.user.id) return res.status(403).json({ error: 'You did not claim this listing' });
    if (rows[0].status === 'PickedUp' || rows[0].status === 'Rescued') return res.status(400).json({ error: 'Cannot unclaim picked up item' });

    await pool.query("UPDATE listings SET status = 'Available', claimed_by_id = NULL WHERE id = ?", [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.patch('/api/listings/:id/pickup', authenticateToken, async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT status, claimed_by_id FROM listings WHERE id = ?', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Listing not found' });
    if (rows[0].status !== 'Claimed' || String(rows[0].claimed_by_id) !== String(req.user.id)) {
      return res.status(400).json({ error: 'Must be actively claimed by you' });
    }

    await pool.query("UPDATE listings SET picked_up = true, status = 'PickedUp' WHERE id = ?", [req.params.id]);
    logAudit(req.user.id, 'PICKUP_LISTING', req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- Reports ---
app.post('/api/reports', authenticateToken, async (req, res) => {
  try {
    const { listing_id, reason } = req.body;
    if (!listing_id || !reason) return res.status(400).json({ error: 'Missing listing ID or reason' });

    await pool.query('INSERT INTO reports (listing_id, reported_by_id, reason) VALUES (?, ?, ?)', [listing_id, req.user.id, reason]);
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.get('/api/reports', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT r.id, r.reason, r.status, r.created_at, l.title as listing_title, l.id as listing_id, reporter.name as reporter_name, reporter.id as reporter_id
      FROM reports r JOIN listings l ON r.listing_id = l.id JOIN organizations reporter ON r.reported_by_id = reporter.id ORDER BY r.created_at DESC
    `);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.put('/api/reports/:id/resolve', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await pool.query('UPDATE reports SET status = ? WHERE id = ?', ['Resolved', req.params.id]);
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- Profile & Organizations ---
app.get('/api/orgs', authenticateToken, async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT id, name, email, type, status, created_at FROM organizations');
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.put('/api/orgs/:id/status', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await pool.query('UPDATE organizations SET status = ? WHERE id = ?', [req.body.status, req.params.id]);
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.delete('/api/orgs/:id', authenticateToken, requireAdmin, async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const orgId = req.params.id;

    await connection.query('DELETE FROM reports WHERE reported_by_id = ?', [orgId]);
    await connection.query("UPDATE listings SET status = 'Available', claimed_by_id = NULL, picked_up = false WHERE claimed_by_id = ?", [orgId]);

    const [listings] = await connection.query('SELECT id FROM listings WHERE donor_id = ?', [orgId]);
    if (listings.length > 0) {
      const listingIds = listings.map(l => l.id);
      await connection.query('DELETE FROM reports WHERE listing_id IN (?)', [listingIds]);
      await connection.query('DELETE FROM listings WHERE donor_id = ?', [orgId]);
    }

    const [result] = await connection.query('DELETE FROM organizations WHERE id = ?', [orgId]);
    if (result.affectedRows === 0) {
      await connection.rollback();
      return res.status(404).json({ error: 'Organization not found' });
    }

    await connection.commit();
    res.json({ success: true });
  } catch (err) {
    await connection.rollback();
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  } finally {
    connection.release();
  }
});

app.put('/api/profile', authenticateToken, async (req, res) => {
  try {
    const { name, phone, address } = req.body;
    await pool.query('UPDATE organizations SET name = ?, phone = ?, address = ? WHERE id = ?', [sanitize(name), sanitize(phone), sanitize(address), req.user.id]);
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.put('/api/auth/password', authenticateToken, async (req, res) => {
  try {
    if (!req.body.password) return res.status(400).json({ error: "Password cannot be empty" });
    const hashedPassword = await bcrypt.hash(req.body.password, 10);
    await pool.query('UPDATE organizations SET password = ? WHERE id = ?', [hashedPassword, req.user.id]);
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- Start Server ---
app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
});