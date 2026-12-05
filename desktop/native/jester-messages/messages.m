/**
 * jester-messages: what Jester's Messages integration needs from macOS that Node can't ask for itself.
 *
 *   contactsStatus()          'not-determined' | 'allowed' | 'denied' | 'restricted'
 *   contactsAsk()             macOS's Contacts question, if it's never been answered; the status as it stands
 *   contacts()                a Promise of {list, relations}: every contact's name, nickname, organization, phone
 *                             numbers and email addresses (each with its label), and the user's own card's related
 *                             names ("mother": "Jane Chavan"). Read on a worker thread: a large address book never
 *                             holds up Jester's main thread. Only call it once Contacts is allowed: asked before, a
 *                             read is what makes macOS put its question
 *   automation(bundle, ask)   a Promise of whether Jester may send Apple events to an app (Messages:
 *                             'com.apple.MobileSMS'): 'granted' | 'denied' | 'not-determined' | 'not-running' |
 *                             'unknown'. With `ask`, macOS's question is put if it's never been answered, and the
 *                             Promise waits for the answer (on a worker thread, never the main one)
 *
 * Loaded into Jester's main process (src/main/messages/contacts.js), so macOS's questions name him and the answers
 * are kept under his bundle ID. A Node-API module, built by scripts/build-messages.mjs with the Xcode command line
 * tools; the few Node-API declarations it needs are written out below, so it needs no headers.
 */

#import <Contacts/Contacts.h>
#import <CoreServices/CoreServices.h>
#import <Foundation/Foundation.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef struct napi_async_work__ *napi_async_work;
typedef struct napi_deferred__ *napi_deferred;
typedef int napi_status;
typedef napi_value (*napi_callback)(napi_env env, napi_callback_info info);
typedef void (*napi_async_execute_callback)(napi_env env, void *data);
typedef void (*napi_async_complete_callback)(napi_env env, napi_status status, void *data);

extern napi_status napi_create_function(napi_env env, const char *name, size_t length, napi_callback cb, void *data, napi_value *result);
extern napi_status napi_create_object(napi_env env, napi_value *result);
extern napi_status napi_set_named_property(napi_env env, napi_value object, const char *name, napi_value value);
extern napi_status napi_create_string_utf8(napi_env env, const char *text, size_t length, napi_value *result);
extern napi_status napi_create_double(napi_env env, double value, napi_value *result);
extern napi_status napi_get_null(napi_env env, napi_value *result);
extern napi_status napi_get_boolean(napi_env env, bool value, napi_value *result);
extern napi_status napi_create_array_with_length(napi_env env, size_t length, napi_value *result);
extern napi_status napi_set_element(napi_env env, napi_value object, uint32_t index, napi_value value);
extern napi_status napi_get_cb_info(napi_env env, napi_callback_info cbinfo, size_t *argc, napi_value *argv, napi_value *this_arg, void **data);
extern napi_status napi_get_value_string_utf8(napi_env env, napi_value value, char *buf, size_t bufsize, size_t *result);
extern napi_status napi_get_value_bool(napi_env env, napi_value value, bool *result);
extern napi_status napi_create_error(napi_env env, napi_value code, napi_value msg, napi_value *result);
extern napi_status napi_create_promise(napi_env env, napi_deferred *deferred, napi_value *promise);
extern napi_status napi_resolve_deferred(napi_env env, napi_deferred deferred, napi_value resolution);
extern napi_status napi_reject_deferred(napi_env env, napi_deferred deferred, napi_value rejection);
extern napi_status napi_create_async_work(napi_env env, napi_value async_resource, napi_value async_resource_name, napi_async_execute_callback execute, napi_async_complete_callback complete, void *data, napi_async_work *result);
extern napi_status napi_queue_async_work(napi_env env, napi_async_work work);
extern napi_status napi_delete_async_work(napi_env env, napi_async_work work);

#define WHOLE ((size_t)-1)
/** Past this many, an address book is read no further: enough for anyone's, and a bound on the memory it takes. */
#define MOST_CONTACTS 20000

static napi_value text(napi_env env, const char *value) {
  napi_value result;
  napi_create_string_utf8(env, value ? value : "", WHOLE, &result);
  return result;
}

/** An Objective-C value made of strings, numbers, arrays and dictionaries, as the same in JavaScript. */
static napi_value toJS(napi_env env, id value) {
  napi_value result;
  if ([value isKindOfClass:[NSString class]]) return text(env, [(NSString *)value UTF8String]);
  if ([value isKindOfClass:[NSNumber class]]) {
    napi_create_double(env, [(NSNumber *)value doubleValue], &result);
    return result;
  }
  if ([value isKindOfClass:[NSArray class]]) {
    NSArray *items = value;
    napi_create_array_with_length(env, items.count, &result);
    for (NSUInteger index = 0; index < items.count; index++) napi_set_element(env, result, (uint32_t)index, toJS(env, items[index]));
    return result;
  }
  if ([value isKindOfClass:[NSDictionary class]]) {
    NSDictionary *items = value;
    napi_create_object(env, &result);
    for (NSString *key in items) napi_set_named_property(env, result, key.UTF8String, toJS(env, items[key]));
    return result;
  }
  napi_get_null(env, &result);
  return result;
}

static const char *contactsStatusName(void) {
  switch ([CNContactStore authorizationStatusForEntityType:CNEntityTypeContacts]) {
    case CNAuthorizationStatusNotDetermined:
      return "not-determined";
    case CNAuthorizationStatusDenied:
      return "denied";
    case CNAuthorizationStatusRestricted:
      return "restricted";
    default:
      // Authorized, or (newer systems) limited to the contacts the user chose: what's shared can be read.
      return "allowed";
  }
}

static NSString *labelOf(NSString *label) {
  if (!label.length) return @"";
  NSString *said = [CNLabeledValue localizedStringForLabel:label];
  return said.length ? said : label;
}

typedef struct {
  napi_async_work work;
  napi_deferred deferred;
  /** 0: contacts; 1: automation. */
  int kind;
  char bundle[256];
  bool ask;
  /** What a worker made, kept across threads: an NSDictionary (contacts), or an NSString (why it failed). */
  CFTypeRef result;
  CFTypeRef failure;
  OSStatus status;
} Job;

static void readContacts(napi_env env, void *data) {
  Job *job = data;
  @autoreleasepool {
    CNContactStore *store = [[CNContactStore alloc] init];
    NSArray *keys = @[ CNContactGivenNameKey, CNContactFamilyNameKey, CNContactNicknameKey, CNContactOrganizationNameKey, CNContactPhoneNumbersKey, CNContactEmailAddressesKey ];
    CNContactFetchRequest *request = [[CNContactFetchRequest alloc] initWithKeysToFetch:keys];
    request.unifyResults = YES;
    NSMutableArray *list = [NSMutableArray array];
    NSError *error = nil;
    BOOL read = [store enumerateContactsWithFetchRequest:request error:&error usingBlock:^(CNContact *contact, BOOL *stop) {
      NSMutableArray *phones = [NSMutableArray array];
      for (CNLabeledValue<CNPhoneNumber *> *item in contact.phoneNumbers) {
        NSString *number = item.value.stringValue;
        if (number.length) [phones addObject:@{ @"label" : labelOf(item.label), @"value" : number }];
      }
      NSMutableArray *emails = [NSMutableArray array];
      for (CNLabeledValue<NSString *> *item in contact.emailAddresses) {
        if (item.value.length) [emails addObject:@{ @"label" : labelOf(item.label), @"value" : item.value }];
      }
      if (!phones.count && !emails.count) return;
      [list addObject:@{
        @"id" : contact.identifier ?: @"",
        @"given" : contact.givenName ?: @"",
        @"family" : contact.familyName ?: @"",
        @"nick" : contact.nickname ?: @"",
        @"org" : contact.organizationName ?: @"",
        @"phones" : phones,
        @"emails" : emails
      }];
      if (list.count >= MOST_CONTACTS) *stop = YES;
    }];
    if (!read) {
      job->failure = CFBridgingRetain(error.localizedDescription ?: @"Contacts couldn’t be read.");
      return;
    }
    // The user's own card: whom they've named as their mother, father, partner, and so on.
    NSMutableArray *relations = [NSMutableArray array];
    NSError *notMe = nil;
    CNContact *me = [store unifiedMeContactWithKeysToFetch:@[ CNContactRelationsKey ] error:&notMe];
    for (CNLabeledValue<CNContactRelation *> *item in me.contactRelations) {
      if (item.value.name.length) [relations addObject:@{ @"label" : labelOf(item.label), @"name" : item.value.name }];
    }
    job->result = CFBridgingRetain(@{ @"list" : list, @"relations" : relations });
  }
}

static void askAutomation(napi_env env, void *data) {
  Job *job = data;
  AEAddressDesc target;
  OSErr made = AECreateDesc(typeApplicationBundleID, job->bundle, strlen(job->bundle), &target);
  if (made != noErr) {
    job->status = made;
    return;
  }
  job->status = AEDeterminePermissionToAutomateTarget(&target, typeWildCard, typeWildCard, job->ask ? true : false);
  AEDisposeDesc(&target);
}

static const char *automationName(OSStatus status) {
  switch (status) {
    case noErr:
      return "granted";
    case errAEEventNotPermitted:
      return "denied";
    case errAEEventWouldRequireUserConsent:
      return "not-determined";
    case procNotFound:
      return "not-running";
    default:
      return "unknown";
  }
}

static void finished(napi_env env, napi_status status, void *data) {
  Job *job = data;
  @autoreleasepool {
    if (job->kind == 1) {
      napi_resolve_deferred(env, job->deferred, text(env, automationName(job->status)));
    } else if (job->result) {
      id result = CFBridgingRelease(job->result);
      job->result = NULL;
      napi_resolve_deferred(env, job->deferred, toJS(env, result));
    } else {
      NSString *why = job->failure ? CFBridgingRelease(job->failure) : @"Contacts couldn’t be read.";
      job->failure = NULL;
      napi_value error;
      napi_create_error(env, NULL, text(env, why.UTF8String), &error);
      napi_reject_deferred(env, job->deferred, error);
    }
  }
  napi_delete_async_work(env, job->work);
  free(job);
}

static napi_value start(napi_env env, Job *job, napi_async_execute_callback execute, const char *name) {
  napi_value promise;
  napi_create_promise(env, &job->deferred, &promise);
  napi_create_async_work(env, NULL, text(env, name), execute, finished, job, &job->work);
  napi_queue_async_work(env, job->work);
  return promise;
}

static napi_value ContactsStatus(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    return text(env, contactsStatusName());
  }
}

/** Kept until macOS answers: the question goes with the store that asked it. */
static CNContactStore *asking;

static napi_value ContactsAsk(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    if ([CNContactStore authorizationStatusForEntityType:CNEntityTypeContacts] == CNAuthorizationStatusNotDetermined) {
      if (!asking) asking = [[CNContactStore alloc] init];
      [asking requestAccessForEntityType:CNEntityTypeContacts completionHandler:^(BOOL granted, NSError *error) {
      }];
    }
    return text(env, contactsStatusName());
  }
}

static napi_value Contacts(napi_env env, napi_callback_info info) {
  Job *job = calloc(1, sizeof(Job));
  job->kind = 0;
  return start(env, job, readContacts, "jester-contacts");
}

static napi_value Automation(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  Job *job = calloc(1, sizeof(Job));
  job->kind = 1;
  size_t length = 0;
  if (argc >= 1) napi_get_value_string_utf8(env, argv[0], job->bundle, sizeof(job->bundle), &length);
  if (!length) strncpy(job->bundle, "com.apple.MobileSMS", sizeof(job->bundle) - 1);
  bool ask = false;
  if (argc >= 2) napi_get_value_bool(env, argv[1], &ask);
  job->ask = ask;
  return start(env, job, askAutomation, "jester-automation");
}

static void expose(napi_env env, napi_value exports, const char *name, napi_callback cb) {
  napi_value fn;
  napi_create_function(env, name, WHOLE, cb, NULL, &fn);
  napi_set_named_property(env, exports, name, fn);
}

__attribute__((visibility("default"))) int32_t node_api_module_get_api_version_v1(void) {
  return 8;
}

__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  expose(env, exports, "contactsStatus", ContactsStatus);
  expose(env, exports, "contactsAsk", ContactsAsk);
  expose(env, exports, "contacts", Contacts);
  expose(env, exports, "automation", Automation);
  return exports;
}
