import requests
import urllib.parse

# تجهيز المعاملات
prompt = "كيف حلك"
url = "https://worm-gpt.cc.cd/worm.php"
params = {"prompt": prompt}

# الهيدرز (Headers)
headers = {
    "authority": "worm-gpt.cc.cd",
    "accept": "application/json, text/plain, */*",
    "accept-language": "ar-EG,ar;q=0.9,en-US;q=0.8,en;q=0.7",
    "cookie": "worm_session=cca0cc8e809101925a3753689a24daf2",
    "referer": "https://worm-gpt.cc.cd/index.php",
    "sec-ch-ua": '"Chromium";v="137", "Not/A)Brand";v="24"',
    "sec-ch-ua-mobile": "?1",
    "sec-ch-ua-platform": '"Android"',
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-origin",
    "user-agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36",
}

try:
    # إرسال الطلب
    response = requests.get(url, params=params, headers=headers, timeout=30)
    
    # طباعة حالة الرد
    print(f"Status Code: {response.status_code}")
    
    # محاولة عرض الرد كـ JSON
    try:
        data = response.json()
        print("Response JSON:")
        print(data)
    except ValueError:
        # إذا لم يكن JSON
        print("Response Text:")
        print(response.text)

except requests.exceptions.RequestException as e:
    print(f"حدث خطأ أثناء الطلب: {e}")