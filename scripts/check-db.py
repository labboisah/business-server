import sqlite3, json, sys

db = sqlite3.connect('./data/shop-development.sqlite')
db.row_factory = sqlite3.Row

users = db.execute('SELECT uuid, username, status, force_password_change FROM users').fetchall()
roles = db.execute('SELECT uuid, name FROM roles').fetchall()
install = db.execute('SELECT activation_state, business_name, branch_name FROM app_installation LIMIT 1').fetchone()
user_roles = db.execute('SELECT u.username, r.name as role FROM user_roles ur JOIN users u ON u.uuid = ur.user_uuid JOIN roles r ON r.uuid = ur.role_uuid').fetchall()

print('=== Users ===')
for u in users: print(dict(u))
print('\n=== User Roles ===')
for ur in user_roles: print(dict(ur))
print('\n=== Roles ===')
for r in roles: print(dict(r))
print('\n=== Installation ===')
if install: print(dict(install))
print('\nUser count:', len(users))
db.close()
