const bcrypt = require('bcrypt');

const hash = '$2b$10$vXJ5CmxsJHSvsIYVQis3keaLOS59brWcQqKeT.m1V9wCGyAFJIpsK';
const passwords = ['admin', 'admin123', 'password', '123456', 'admin@123', 'admin@gmail.com', 'Admin@123', 'Admin123'];

async function testPasswords() {
  for (const pwd of passwords) {
    const match = await bcrypt.compare(pwd, hash);
    if (match) {
      console.log('Password found:', pwd);
      return;
    }
  }
  console.log('Password not found in list.');
}

testPasswords();
