const axios = require('axios');
const jwt = require('jsonwebtoken');
require('dotenv').config({path: '.env'});

(async () => {
    // Generate a token for a mock Recipient
    const mockUser = { id: 5, type: 'Recipient', name: 'Mock Recipient Org' };
    const token = jwt.sign(mockUser, process.env.JWT_SECRET);
    
    try {
        const res = await axios.patch('http://localhost:3001/api/listings/7/claim', {}, {
            headers: { Authorization: `Bearer ${token}` }
        });
        console.log("Success:", res.data);
    } catch (err) {
        console.log("Error:", err.response ? err.response.data : err.message);
    }
})();
